# Plan-only tests with mocked providers: no Azure sign-in, nothing created.
# They pin what the bootstrap promises: the kitchen's names and region, deploy
# identities that trust only this repository's GitHub Environments, and a budget
# that counts only the kitchen's resource groups.
# Run with: terraform -chdir=infra/bootstrap test

mock_provider "azurerm" {}
mock_provider "azuread" {}

# Each deploy identity gets a known object ID at plan time, so the role-assignment
# conditions, which name it, can be read.
override_resource {
  target          = azuread_service_principal.deploy["dev"]
  override_during = plan
  values          = { object_id = "00000000-0000-0000-0000-0000000000d1" }
}

override_resource {
  target          = azuread_service_principal.deploy["prod"]
  override_during = plan
  values          = { object_id = "00000000-0000-0000-0000-0000000000f1" }
}

variables {
  subscription_id      = "00000000-0000-0000-0000-000000000001"
  tenant_id            = "00000000-0000-0000-0000-000000000002"
  budget_contact_email = "alerts@example.com"
}

run "dev_and_prod_get_kitchen_resource_groups_in_centralus" {
  command = plan

  assert {
    condition     = toset(keys(azurerm_resource_group.environment)) == toset(["dev", "prod"])
    error_message = "The bootstrap must set up dev and prod by default."
  }

  assert {
    condition     = azurerm_resource_group.environment["dev"].name == "rg-kitchen-dev" && azurerm_resource_group.environment["prod"].name == "rg-kitchen-prod"
    error_message = "Environment resource groups must be named rg-kitchen-<env>."
  }

  assert {
    condition     = alltrue([for g in azurerm_resource_group.environment : g.location == "centralus"])
    error_message = "Environment resource groups must be in centralus."
  }
}

run "state_has_one_container_per_environment_and_no_account_keys" {
  command = plan

  assert {
    condition     = azurerm_resource_group.state.name == "rg-kitchen-tfstate"
    error_message = "The state resource group must be rg-kitchen-tfstate."
  }

  assert {
    condition     = azurerm_resource_group.state.location == "centralus" && azurerm_storage_account.state.location == "centralus"
    error_message = "State lives in centralus with the rest of the kitchen."
  }

  assert {
    condition     = startswith(azurerm_storage_account.state.name, "stkitchentf") && length(azurerm_storage_account.state.name) <= 24
    error_message = "The state account must be stkitchentf<suffix> and fit Azure's 24-character limit."
  }

  assert {
    condition     = azurerm_storage_account.state.shared_access_key_enabled == false
    error_message = "State must be reached with Entra ID only, never an account key."
  }

  assert {
    condition     = toset([for c in azurerm_storage_container.state : c.name]) == toset(["tfstate-dev", "tfstate-prod"])
    error_message = "Each environment needs its own tfstate-<env> container."
  }
}

run "deploy_identities_trust_only_this_repos_github_environment" {
  command = plan

  assert {
    condition     = azuread_application.deploy["dev"].display_name == "kitchen-github-dev" && azuread_application.deploy["prod"].display_name == "kitchen-github-prod"
    error_message = "Deploy identities must be named kitchen-github-<env>."
  }

  assert {
    condition     = azuread_application_federated_identity_credential.github_environment["dev"].subject == "repo:AdamTheAnalyst291@225034465/RecipeTracking@1433625977:environment:dev"
    error_message = "The dev identity must trust only the dev GitHub Environment of this repository, by immutable IDs."
  }

  assert {
    condition     = azuread_application_federated_identity_credential.github_environment["prod"].subject == "repo:AdamTheAnalyst291@225034465/RecipeTracking@1433625977:environment:prod"
    error_message = "The prod identity must trust only the prod GitHub Environment of this repository, by immutable IDs."
  }

  assert {
    condition     = alltrue([for c in azuread_application_federated_identity_credential.github_environment : c.issuer == "https://token.actions.githubusercontent.com" && c.audiences == tolist(["api://AzureADTokenExchange"])])
    error_message = "Federated credentials must accept only GitHub Actions tokens meant for Azure."
  }
}

run "deploy_identities_get_contributor_only_on_their_own_group" {
  command = plan

  assert {
    condition     = alltrue([for e, a in azurerm_role_assignment.deploy_contributor : a.role_definition_name == "Contributor"])
    error_message = "Each deploy identity is Contributor on its resource group."
  }

  assert {
    condition     = alltrue([for e, a in azurerm_role_assignment.deploy_role_assignments : a.role_definition_name == "Role Based Access Control Administrator" && a.condition != null])
    error_message = "Role assignment rights must be limited by a condition."
  }

  assert {
    condition     = alltrue([for e, a in azurerm_role_assignment.deploy_state : a.role_definition_name == "Storage Blob Data Contributor"])
    error_message = "Each deploy identity may write only its own state container."
  }
}

run "kitchen_budget_is_10_a_month_and_counts_only_kitchen_groups" {
  command = plan

  assert {
    condition     = azurerm_consumption_budget_subscription.kitchen.name == "kitchen-monthly" && azurerm_consumption_budget_subscription.kitchen.amount == 10
    error_message = "The kitchen budget is kitchen-monthly, $10 a month."
  }

  assert {
    condition     = one(azurerm_consumption_budget_subscription.kitchen.filter[0].dimension).name == "ResourceGroupName"
    error_message = "The kitchen budget must be filtered by resource group, not count the whole subscription."
  }

  assert {
    condition     = toset(one(azurerm_consumption_budget_subscription.kitchen.filter[0].dimension).values) == toset(["rg-kitchen-tfstate", "rg-kitchen-dev", "rg-kitchen-prod"])
    error_message = "The kitchen budget must count the kitchen's resource groups and nothing else."
  }

  assert {
    condition     = toset([for n in azurerm_consumption_budget_subscription.kitchen.notification : "${n.threshold_type}:${n.threshold}"]) == toset(["Actual:50", "Actual:100", "Forecasted:100"])
    error_message = "Alerts go out at 50% and 100% of actual spend and 100% of forecast."
  }
}

run "only_dev_uat_and_prod_are_allowed" {
  command = plan

  variables {
    environments = ["dev", "staging"]
  }

  expect_failures = [var.environments]
}

# --- Backup identity (card S2) -------------------------------------------------

run "prod_gets_a_backup_identity_that_trusts_only_the_prod_backup_environment" {
  command = plan

  assert {
    condition     = toset(keys(azuread_application.backup)) == toset(["prod"])
    error_message = "Only Prod has a backup identity."
  }

  assert {
    condition     = azuread_application.backup["prod"].display_name == "kitchen-github-prod-backup"
    error_message = "The backup identity must be named kitchen-github-prod-backup."
  }

  assert {
    condition     = azuread_application_federated_identity_credential.backup_environment["prod"].subject == "repo:AdamTheAnalyst291@225034465/RecipeTracking@1433625977:environment:prod-backup"
    error_message = "The backup identity must trust the prod-backup GitHub Environment only, never prod itself."
  }

  assert {
    condition     = azuread_application_federated_identity_credential.backup_environment["prod"].issuer == "https://token.actions.githubusercontent.com" && azuread_application_federated_identity_credential.backup_environment["prod"].audiences == tolist(["api://AzureADTokenExchange"])
    error_message = "The backup identity's credential must be GitHub's OIDC issuer and audience."
  }
}

run "deploy_identities_may_grant_storage_blob_data_contributor_for_the_exports" {
  command = plan

  assert {
    condition     = strcontains(azurerm_role_assignment.deploy_role_assignments["prod"].condition, "ba92f5b4-2d11-453d-a403-e96b0029c9fe")
    error_message = "Prod's deploy identity must be able to grant Storage Blob Data Contributor (the backup identity's role on the export container)."
  }

  assert {
    condition     = !strcontains(azurerm_role_assignment.deploy_role_assignments["prod"].condition, "8e3af657-a8ff-443c-a75c-2fe8c4bcb635")
    error_message = "The deploy identity must never be able to grant Owner."
  }
}

run "deploy_identities_may_grant_key_vault_secrets_officer_for_the_token_vault" {
  command = plan

  assert {
    condition     = alltrue([for e in ["dev", "prod"] : strcontains(azurerm_role_assignment.deploy_role_assignments[e].condition, "b86a8fe4-44ce-4948-aee5-eccb2c155cd7")])
    error_message = "Each deploy identity must be able to grant Key Vault Secrets Officer (the API's role on the token-only vault, card $2)."
  }

  assert {
    condition     = alltrue([for e in ["dev", "prod"] : !strcontains(azurerm_role_assignment.deploy_role_assignments[e].condition, "18d7d88d-d35e-4fb5-a5c3-7773c20a72d9")])
    error_message = "The deploy identity must never be able to grant User Access Administrator."
  }
}

run "no_backup_identity_without_prod" {
  command = plan

  variables {
    environments = ["dev"]
  }

  assert {
    condition     = length(azuread_application.backup) == 0
    error_message = "Without Prod there is nothing to back up."
  }
}

# --- Warehouse identity (card W1) ------------------------------------------------

run "dev_gets_a_warehouse_identity_that_trusts_only_the_dev_warehouse_environment" {
  command = plan

  assert {
    condition     = toset(keys(azuread_application.warehouse)) == toset(["dev"])
    error_message = "Only Dev has a warehouse identity for now; Prod joins later."
  }

  assert {
    condition     = azuread_application.warehouse["dev"].display_name == "kitchen-github-dev-warehouse"
    error_message = "The warehouse identity must be named kitchen-github-dev-warehouse."
  }

  assert {
    condition     = azuread_application_federated_identity_credential.warehouse_environment["dev"].subject == "repo:AdamTheAnalyst291@225034465/RecipeTracking@1433625977:environment:dev-warehouse"
    error_message = "The warehouse identity must trust the dev-warehouse GitHub Environment only, never dev itself."
  }

  assert {
    condition     = azuread_application_federated_identity_credential.warehouse_environment["dev"].issuer == "https://token.actions.githubusercontent.com" && azuread_application_federated_identity_credential.warehouse_environment["dev"].audiences == tolist(["api://AzureADTokenExchange"])
    error_message = "The warehouse identity's credential must be GitHub's OIDC issuer and audience."
  }
}

run "no_warehouse_identity_without_dev" {
  command = plan

  variables {
    environments = ["prod"]
  }

  assert {
    condition     = length(azuread_application.warehouse) == 0
    error_message = "Without Dev there is no warehouse build yet."
  }
}

# --- Deploy identities can't grant roles to themselves (card SEC7) ---------------

run "deploy_identities_can_grant_roles_only_to_other_service_principals" {
  command = plan

  # A self-grant is refused: role assignment writes need a principal other than the
  # deploy identity itself, and the new assignment's principal must be a service principal.
  assert {
    condition     = strcontains(azurerm_role_assignment.deploy_role_assignments["dev"].condition, "@Request[Microsoft.Authorization/roleAssignments:PrincipalId] ForAnyOfAllValues:GuidNotEquals {00000000-0000-0000-0000-0000000000d1}")
    error_message = "The dev deploy identity must not be able to grant a role to itself."
  }

  assert {
    condition     = strcontains(azurerm_role_assignment.deploy_role_assignments["prod"].condition, "@Request[Microsoft.Authorization/roleAssignments:PrincipalId] ForAnyOfAllValues:GuidNotEquals {00000000-0000-0000-0000-0000000000f1}")
    error_message = "The prod deploy identity must not be able to grant a role to itself."
  }

  assert {
    condition     = alltrue([for e, a in azurerm_role_assignment.deploy_role_assignments : strcontains(a.condition, "@Request[Microsoft.Authorization/roleAssignments:PrincipalType] ForAnyOfAnyValues:StringEqualsIgnoreCase {'ServicePrincipal'}")])
    error_message = "Deploy identities may grant roles to service principals only (the API, backup and warehouse identities), never to users or groups."
  }

  # Deletes follow the same rule, on the existing assignment (@Resource).
  assert {
    condition     = strcontains(azurerm_role_assignment.deploy_role_assignments["prod"].condition, "@Resource[Microsoft.Authorization/roleAssignments:PrincipalId] ForAnyOfAllValues:GuidNotEquals {00000000-0000-0000-0000-0000000000f1}")
    error_message = "The prod deploy identity must not be able to remove its own role assignments either."
  }

  assert {
    condition     = alltrue([for e, a in azurerm_role_assignment.deploy_role_assignments : strcontains(a.condition, "@Resource[Microsoft.Authorization/roleAssignments:PrincipalType] ForAnyOfAnyValues:StringEqualsIgnoreCase {'ServicePrincipal'}")])
    error_message = "Deploy identities may remove only service principals' role assignments, so they can't take Adam's own access away."
  }

  # Each identity is excluded by its own ID, not the other environment's.
  assert {
    condition     = !strcontains(azurerm_role_assignment.deploy_role_assignments["dev"].condition, "00000000-0000-0000-0000-0000000000f1") && !strcontains(azurerm_role_assignment.deploy_role_assignments["prod"].condition, "00000000-0000-0000-0000-0000000000d1")
    error_message = "Each deploy identity's condition must name that identity itself."
  }

  # The whole condition, with whitespace collapsed: each action's three limits are joined
  # with AND inside that action's branch, so none can be satisfied on its own.
  assert {
    condition = trimspace(replace(azurerm_role_assignment.deploy_role_assignments["dev"].condition, "/\\s+/", " ")) == join(" ", [
      "( ( !(ActionMatches{'Microsoft.Authorization/roleAssignments/write'}) ) OR (",
      "@Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {b7e6dc6d-f1e8-4753-8033-0f276bb0955b, 4633458b-17de-408a-b874-0445c86b69e6, ba92f5b4-2d11-453d-a403-e96b0029c9fe, b86a8fe4-44ce-4948-aee5-eccb2c155cd7, 336c2321-6f7f-4c93-9fad-8bb6cc4fc095}",
      "AND @Request[Microsoft.Authorization/roleAssignments:PrincipalId] ForAnyOfAllValues:GuidNotEquals {00000000-0000-0000-0000-0000000000d1}",
      "AND @Request[Microsoft.Authorization/roleAssignments:PrincipalType] ForAnyOfAnyValues:StringEqualsIgnoreCase {'ServicePrincipal'}",
      ") ) AND ( ( !(ActionMatches{'Microsoft.Authorization/roleAssignments/delete'}) ) OR (",
      "@Resource[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {b7e6dc6d-f1e8-4753-8033-0f276bb0955b, 4633458b-17de-408a-b874-0445c86b69e6, ba92f5b4-2d11-453d-a403-e96b0029c9fe, b86a8fe4-44ce-4948-aee5-eccb2c155cd7, 336c2321-6f7f-4c93-9fad-8bb6cc4fc095}",
      "AND @Resource[Microsoft.Authorization/roleAssignments:PrincipalId] ForAnyOfAllValues:GuidNotEquals {00000000-0000-0000-0000-0000000000d1}",
      "AND @Resource[Microsoft.Authorization/roleAssignments:PrincipalType] ForAnyOfAnyValues:StringEqualsIgnoreCase {'ServicePrincipal'}",
      ") )",
    ])
    error_message = "A role assignment write or delete must match an allowed role AND another principal AND a service principal."
  }
}

# --- SQL firewall rules for scheduled jobs (card F7) ------------------------------

run "a_custom_role_lets_a_job_add_and_remove_sql_firewall_rules_and_nothing_else" {
  command = plan

  assert {
    condition     = azurerm_role_definition.sql_firewall_rules.name == "Kitchen SQL firewall rules"
    error_message = "The role must be called Kitchen SQL firewall rules."
  }

  assert {
    condition     = azurerm_role_definition.sql_firewall_rules.role_definition_id == "336c2321-6f7f-4c93-9fad-8bb6cc4fc095"
    error_message = "The role keeps a fixed ID: the environment module assigns it by that ID, and the delegable roles list it."
  }

  assert {
    condition = toset(one(azurerm_role_definition.sql_firewall_rules.permissions).actions) == toset([
      "Microsoft.Sql/servers/firewallRules/read",
      "Microsoft.Sql/servers/firewallRules/write",
      "Microsoft.Sql/servers/firewallRules/delete",
    ])
    error_message = "The role may read, add and delete SQL firewall rules, and nothing else."
  }

  assert {
    condition     = length(coalesce(one(azurerm_role_definition.sql_firewall_rules.permissions).data_actions, [])) == 0
    error_message = "The role has no data actions."
  }

  assert {
    condition     = azurerm_role_definition.sql_firewall_rules.scope == "/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg-kitchen-dev"
    error_message = "The role is defined under a kitchen resource group, never the whole subscription."
  }

  assert {
    condition = toset(azurerm_role_definition.sql_firewall_rules.assignable_scopes) == toset([
      "/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg-kitchen-dev",
      "/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg-kitchen-prod",
    ])
    error_message = "The role can be assigned only inside the kitchen's environment resource groups."
  }
}

run "deploy_identities_may_grant_the_sql_firewall_role" {
  command = plan

  assert {
    condition     = alltrue([for e in ["dev", "prod"] : strcontains(azurerm_role_assignment.deploy_role_assignments[e].condition, "336c2321-6f7f-4c93-9fad-8bb6cc4fc095")])
    error_message = "Each deploy identity must be able to grant Kitchen SQL firewall rules (the backup and warehouse identities' role on their SQL server)."
  }

  assert {
    condition     = alltrue([for e in ["dev", "prod"] : !strcontains(azurerm_role_assignment.deploy_role_assignments[e].condition, "6d8ee4ec-f05a-4a1d-8b00-a9b17e38b437")])
    error_message = "The deploy identity must never be able to grant SQL Server Contributor; the custom role is the narrow one."
  }
}
