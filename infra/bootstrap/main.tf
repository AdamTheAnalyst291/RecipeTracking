# One-time setup, applied by hand by the subscription owner (see infra/README.md).
# Copied from Setlist's infra/bootstrap and adapted for the kitchen app (ADR-25).
# It creates what the environment roots can't create for themselves:
#   - the resource providers the kitchen app uses, registered on the subscription
#   - a small storage account holding Terraform state, one container per environment
#   - per environment: a resource group, and a GitHub deploy identity that trusts only
#     this repository's GitHub Environment of the same name, with rights on that group
#     and on that environment's state container only
#   - the kitchen's monthly budget alert, counting only the kitchen's resource groups
# The subscription (My-VibeCode) also holds Setlist, which has its own bootstrap.

terraform {
  required_version = ">= 1.17.0, < 2.0.0"

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.81"
    }
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.10"
    }
  }

  # State stays local (terraform.tfstate, git-ignored). It is small and can be
  # rebuilt with terraform import if lost.
}

provider "azurerm" {
  features {}

  # Pinned explicitly so this never runs against whichever subscription the Azure CLI
  # happens to have selected.
  subscription_id = var.subscription_id
  tenant_id       = var.tenant_id

  resource_provider_registrations = "none"
  resource_providers_to_register = [
    "Microsoft.Consumption",
    "Microsoft.Insights", # Application Insights, for the API's logs
    "Microsoft.KeyVault",
    "Microsoft.ManagedIdentity",
    "Microsoft.OperationalInsights", # its Log Analytics workspace
    "Microsoft.Sql",
    "Microsoft.Storage",
    "Microsoft.Web",
  ]

  storage_use_azuread = true
}

provider "azuread" {
  tenant_id = var.tenant_id
}

locals {
  suffix = substr(sha1(var.subscription_id), 0, 6)
  tags = {
    app        = "kitchen"
    managed_by = "terraform-bootstrap"
  }

  state_resource_group_name = "rg-kitchen-tfstate"
  environment_resource_group_names = {
    for e in var.environments : e => "rg-kitchen-${e}"
  }
  environment_resource_group_ids = {
    for e, name in local.environment_resource_group_names : e => "/subscriptions/${var.subscription_id}/resourceGroups/${name}"
  }

  # Roles the deploy identities may hand out inside their own resource group: to the
  # API's managed identity, to the backup identity on the export container (card S2),
  # Key Vault Secrets Officer for the API's identity on the token-only vault, where
  # the API writes bank tokens (card $2, PR #54), and Kitchen SQL firewall rules for the
  # backup and warehouse identities on their SQL server (card F7). Nothing else, so a deploy identity
  # can't make itself Owner. The condition below also stops it granting any of these to
  # itself, or to a user or group (card SEC7).
  delegable_role_ids = [
    "b7e6dc6d-f1e8-4753-8033-0f276bb0955b", # Storage Blob Data Owner
    "4633458b-17de-408a-b874-0445c86b69e6", # Key Vault Secrets User
    "ba92f5b4-2d11-453d-a403-e96b0029c9fe", # Storage Blob Data Contributor
    "b86a8fe4-44ce-4948-aee5-eccb2c155cd7", # Key Vault Secrets Officer
    local.sql_firewall_role_id,             # Kitchen SQL firewall rules (below)
  ]

  # The custom role's fixed ID. infra/modules/environment assigns it by this ID, so the two
  # must match (card F7).
  sql_firewall_role_id = "336c2321-6f7f-4c93-9fad-8bb6cc4fc095"

  # Environments whose database is exported weekly (card S2). Each gets a backup
  # identity of its own, so the scheduled job never signs in as the deploy identity.
  backup_environments = setintersection(var.environments, ["prod"])
  delegable_roles     = join(", ", local.delegable_role_ids)

  # Environments whose warehouse is built nightly (card W1). Prod joins once Dev has run
  # for a while. Each gets a warehouse identity of its own, for the same reason.
  warehouse_environments = setintersection(var.environments, ["dev"])
}

# --- Terraform state -----------------------------------------------------------

resource "azurerm_resource_group" "state" {
  name     = local.state_resource_group_name
  location = var.location
  tags     = local.tags
}

resource "azurerm_storage_account" "state" {
  name                            = "stkitchentf${local.suffix}"
  resource_group_name             = azurerm_resource_group.state.name
  location                        = azurerm_resource_group.state.location
  account_tier                    = "Standard"
  account_replication_type        = "LRS"
  min_tls_version                 = "TLS1_2"
  allow_nested_items_to_be_public = false
  # Entra ID only: state is read with role assignments, never an account key.
  shared_access_key_enabled = false
  tags                      = local.tags

  blob_properties {
    versioning_enabled = true

    delete_retention_policy {
      days = 7
    }

    container_delete_retention_policy {
      days = 7
    }
  }
}

resource "azurerm_storage_container" "state" {
  for_each = var.environments

  name                  = "tfstate-${each.key}"
  storage_account_id    = azurerm_storage_account.state.id
  container_access_type = "private"
}

# --- Per environment -----------------------------------------------------------

resource "azurerm_resource_group" "environment" {
  for_each = var.environments

  name     = local.environment_resource_group_names[each.key]
  location = var.location
  tags     = merge(local.tags, { environment = each.key })
}

resource "azuread_application" "deploy" {
  for_each = var.environments

  display_name = "kitchen-github-${each.key}"
}

resource "azuread_service_principal" "deploy" {
  for_each = var.environments

  client_id = azuread_application.deploy[each.key].client_id
}

# The only way to sign in as this identity: a GitHub Actions job in this repository
# that runs in the GitHub Environment of the same name. No client secret exists.
resource "azuread_application_federated_identity_credential" "github_environment" {
  for_each = var.environments

  application_id = azuread_application.deploy[each.key].id
  display_name   = "github-${replace(var.github_repository, "/", "-")}-${each.key}"
  description    = "GitHub Actions in ${var.github_repository}, environment ${each.key}"
  issuer         = "https://token.actions.githubusercontent.com"
  subject        = "${var.github_oidc_subject_prefix}:environment:${each.key}"
  audiences      = ["api://AzureADTokenExchange"]
}

resource "azurerm_role_assignment" "deploy_contributor" {
  for_each = var.environments

  scope                = azurerm_resource_group.environment[each.key].id
  role_definition_name = "Contributor"
  principal_id         = azuread_service_principal.deploy[each.key].object_id
  principal_type       = "ServicePrincipal"
}

resource "azurerm_role_assignment" "deploy_role_assignments" {
  for_each = var.environments

  scope                = azurerm_resource_group.environment[each.key].id
  role_definition_name = "Role Based Access Control Administrator"
  principal_id         = azuread_service_principal.deploy[each.key].object_id
  principal_type       = "ServicePrincipal"
  description          = "Lets Terraform grant the API's managed identity its storage and Key Vault roles, and the backup and warehouse identities theirs, to service principals other than itself, and nothing else."

  # ABAC on the role assignment (card SEC7, ADR-34). A write must name an allowed role AND a principal other than this deploy
  # identity AND a service principal; a delete must meet the same three on the existing
  # assignment. So kitchen-github-<env> can't give itself Key Vault Secrets User on the token
  # vault, and can't grant to, or remove, a user's or group's assignment (Adam's own access).
  # The API's managed identity and the backup and warehouse identities are all service
  # principals. Syntax: learn.microsoft.com/azure/role-based-access-control/delegate-role-assignments-examples.
  condition_version = "2.0"
  condition         = <<-EOT
    (
     (
      !(ActionMatches{'Microsoft.Authorization/roleAssignments/write'})
     )
     OR
     (
      @Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {${local.delegable_roles}}
      AND
      @Request[Microsoft.Authorization/roleAssignments:PrincipalId] ForAnyOfAllValues:GuidNotEquals {${azuread_service_principal.deploy[each.key].object_id}}
      AND
      @Request[Microsoft.Authorization/roleAssignments:PrincipalType] ForAnyOfAnyValues:StringEqualsIgnoreCase {'ServicePrincipal'}
     )
    )
    AND
    (
     (
      !(ActionMatches{'Microsoft.Authorization/roleAssignments/delete'})
     )
     OR
     (
      @Resource[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {${local.delegable_roles}}
      AND
      @Resource[Microsoft.Authorization/roleAssignments:PrincipalId] ForAnyOfAllValues:GuidNotEquals {${azuread_service_principal.deploy[each.key].object_id}}
      AND
      @Resource[Microsoft.Authorization/roleAssignments:PrincipalType] ForAnyOfAnyValues:StringEqualsIgnoreCase {'ServicePrincipal'}
     )
    )
  EOT
}

resource "azurerm_role_assignment" "deploy_state" {
  for_each = var.environments

  scope                = azurerm_storage_container.state[each.key].id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = azuread_service_principal.deploy[each.key].object_id
  principal_type       = "ServicePrincipal"
}

# --- Backup identity (card S2) ---------------------------------------------------

# Runs the weekly database export (.github/workflows/backup-prod.yml). It signs in only
# from the GitHub Environment <env>-backup, which has no required reviewer (a scheduled
# job can't wait for one) but allows main only. That is why it is a separate identity
# with far less than the deploy identity: no Azure role here at all. Prod's Terraform
# gives it Storage Blob Data Contributor on the export container, and the Deploy Prod
# migration step makes it a read-only database user (db_datareader, VIEW DEFINITION).
resource "azuread_application" "backup" {
  for_each = local.backup_environments

  display_name = "kitchen-github-${each.key}-backup"
}

resource "azuread_service_principal" "backup" {
  for_each = local.backup_environments

  client_id = azuread_application.backup[each.key].client_id
}

resource "azuread_application_federated_identity_credential" "backup_environment" {
  for_each = local.backup_environments

  application_id = azuread_application.backup[each.key].id
  display_name   = "github-${replace(var.github_repository, "/", "-")}-${each.key}-backup"
  description    = "GitHub Actions in ${var.github_repository}, environment ${each.key}-backup"
  issuer         = "https://token.actions.githubusercontent.com"
  subject        = "${var.github_oidc_subject_prefix}:environment:${each.key}-backup"
  audiences      = ["api://AzureADTokenExchange"]
}

# --- Warehouse identity (card W1) -----------------------------------------------

# Runs the nightly dbt build (.github/workflows/warehouse-nightly.yml, ADR-28). It signs in
# only from the GitHub Environment <env>-warehouse, which has no required reviewer (a
# scheduled job can't wait for one) but allows main only. Like the backup identity it gets
# no Azure role here: the environment's Terraform lets it read the one ntfy-topic secret,
# and the Deploy Dev migration step makes it a database user that reads the app's tables
# and builds only in the marts schema (packages/db/sql/warehouse-builder.sql).
resource "azuread_application" "warehouse" {
  for_each = local.warehouse_environments

  display_name = "kitchen-github-${each.key}-warehouse"
}

resource "azuread_service_principal" "warehouse" {
  for_each = local.warehouse_environments

  client_id = azuread_application.warehouse[each.key].client_id
}

resource "azuread_application_federated_identity_credential" "warehouse_environment" {
  for_each = local.warehouse_environments

  application_id = azuread_application.warehouse[each.key].id
  display_name   = "github-${replace(var.github_repository, "/", "-")}-${each.key}-warehouse"
  description    = "GitHub Actions in ${var.github_repository}, environment ${each.key}-warehouse"
  issuer         = "https://token.actions.githubusercontent.com"
  subject        = "${var.github_oidc_subject_prefix}:environment:${each.key}-warehouse"
  audiences      = ["api://AzureADTokenExchange"]
}

# --- SQL firewall rules for scheduled jobs (card F7) ------------------------------

# GitHub-hosted runners aren't always on Azure, and the SQL servers let in only Azure
# services. So each job that connects adds a firewall rule for its runner's own IP and
# removes it at the end (infra/scripts/sql-firewall.sh). The deploy identities can already,
# as Contributor; the backup and warehouse identities have no Azure role. This role lets
# them read, add and delete firewall rules and do nothing else: not change the server,
# its admin or its databases. Each environment's Terraform assigns it on that
# environment's SQL server only, which is why the deploy identities may grant it.
resource "azurerm_role_definition" "sql_firewall_rules" {
  role_definition_id = local.sql_firewall_role_id
  name               = "Kitchen SQL firewall rules"
  description        = "Read, add and delete firewall rules on an Azure SQL server, and nothing else. For the kitchen's scheduled GitHub jobs (card F7)."
  scope              = local.environment_resource_group_ids[sort(tolist(var.environments))[0]]

  permissions {
    actions = [
      "Microsoft.Sql/servers/firewallRules/read",
      "Microsoft.Sql/servers/firewallRules/write",
      "Microsoft.Sql/servers/firewallRules/delete",
    ]
    not_actions = []
  }

  assignable_scopes = [for e in sort(tolist(var.environments)) : local.environment_resource_group_ids[e]]

  # The IDs are built from the names above, so say that the groups come first.
  depends_on = [azurerm_resource_group.environment]
}

# --- Budget --------------------------------------------------------------------

# A subscription budget filtered to the kitchen's resource groups (state included),
# because Setlist shares the subscription and has its own budget.
resource "azurerm_consumption_budget_subscription" "kitchen" {
  name            = "kitchen-monthly"
  subscription_id = "/subscriptions/${var.subscription_id}"
  amount          = var.budget_amount
  time_grain      = "Monthly"

  time_period {
    # Budgets must start on the first of a month.
    start_date = formatdate("YYYY-MM-01'T'00:00:00Z", plantimestamp())
  }

  filter {
    dimension {
      name     = "ResourceGroupName"
      operator = "In"
      values = concat(
        [local.state_resource_group_name],
        [for e in sort(tolist(var.environments)) : local.environment_resource_group_names[e]],
      )
    }
  }

  notification {
    enabled        = true
    operator       = "GreaterThanOrEqualTo"
    threshold      = 50
    threshold_type = "Actual"
    contact_emails = [var.budget_contact_email]
  }

  notification {
    enabled        = true
    operator       = "GreaterThanOrEqualTo"
    threshold      = 100
    threshold_type = "Actual"
    contact_emails = [var.budget_contact_email]
  }

  notification {
    enabled        = true
    operator       = "GreaterThanOrEqualTo"
    threshold      = 100
    threshold_type = "Forecasted"
    contact_emails = [var.budget_contact_email]
  }

  lifecycle {
    ignore_changes = [time_period]
  }
}
