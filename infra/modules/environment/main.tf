# One kitchen environment (Dev, UAT or Prod): web app, API, Key Vault and app database.
# Copied from Setlist's infra/modules/environment and adapted (ADR-25).
# The resource group, the GitHub deploy identity and its role assignments come from
# infra/bootstrap, so this module needs only rights on its own resource group.

data "azurerm_client_config" "current" {}

locals {
  # Globally unique names need a suffix. Deriving it from the subscription, environment
  # and location keeps it stable across runs without storing a random value. The
  # location is included because Azure keeps a deleted or failed resource's name tied
  # to its old region for a while, so a move to another region needs fresh names.
  suffix = substr(sha1("${data.azurerm_client_config.current.subscription_id}-${var.environment}-${var.location}"), 0, 6)

  tags = {
    app         = "kitchen"
    environment = var.environment
    managed_by  = "terraform"
  }

  # Key Vault secret holding the household members' Entra object IDs, comma-separated.
  household_members_secret = "household-members"

  # Vite's dev server, so the web app can call the Dev API from a laptop.
  local_origins = var.environment == "dev" ? ["http://localhost:5173"] : []
}

# --- Web app -----------------------------------------------------------------

resource "azurerm_static_web_app" "web" {
  name                = "swa-kitchen-${var.environment}-${local.suffix}"
  resource_group_name = var.resource_group_name
  location            = var.location
  sku_tier            = "Free"
  sku_size            = "Free"
  tags                = local.tags
}

# --- API ---------------------------------------------------------------------

# Flex Consumption keeps its deployment package and host state in this account.
resource "azurerm_storage_account" "functions" {
  name                            = "stkitchen${var.environment}${local.suffix}"
  resource_group_name             = var.resource_group_name
  location                        = var.location
  account_tier                    = "Standard"
  account_replication_type        = "LRS"
  min_tls_version                 = "TLS1_2"
  allow_nested_items_to_be_public = false
  # Entra ID only (card SEC9): an account key would open the host keys, the timers' locks and
  # the deployment package to whoever holds it. The host and deployments sign in with the
  # app's identity, and Terraform with the deploy identity (storage_use_azuread in the roots).
  shared_access_key_enabled       = false
  default_to_oauth_authentication = true
  tags                            = local.tags
}

resource "azurerm_storage_container" "deployments" {
  name                  = "deployments"
  storage_account_id    = azurerm_storage_account.functions.id
  container_access_type = "private"
}

resource "azurerm_service_plan" "api" {
  name                = "asp-kitchen-${var.environment}"
  resource_group_name = var.resource_group_name
  location            = var.location
  os_type             = "Linux"
  sku_name            = "FC1"
  tags                = local.tags
}

resource "azurerm_function_app_flex_consumption" "api" {
  name                = "func-kitchen-${var.environment}-${local.suffix}"
  resource_group_name = var.resource_group_name
  location            = var.location
  service_plan_id     = azurerm_service_plan.api.id

  runtime_name           = "node"
  runtime_version        = "24"
  instance_memory_in_mb  = 2048
  maximum_instance_count = var.function_maximum_instance_count

  # The app reads its deployment package and host storage with its own identity,
  # so no storage key is kept in its settings.
  storage_container_type      = "blobContainer"
  storage_container_endpoint  = "${azurerm_storage_account.functions.primary_blob_endpoint}${azurerm_storage_container.deployments.name}"
  storage_authentication_type = "SystemAssignedIdentity"

  https_only = true
  # Deploys sign in with Entra ID (OIDC), never with publishing passwords.
  webdeploy_publish_basic_authentication_enabled = false

  identity {
    type = "SystemAssigned"
  }

  app_settings = {
    # The host's own storage (timer locks, host keys), reached with the app's identity (card $7).
    # azurerm 4.81 also writes AzureWebJobsStorage as a connection string with an empty
    # AccountKey (hashicorp/terraform-provider-azurerm#33211). The host reads that first, fails
    # with AuthenticationFailed and never schedules a timer, while HTTP functions keep working.
    # An empty value here replaces the provider's string. The provider hides this key when it
    # reads the app back, so every plan shows it being added again: that diff is expected.
    AzureWebJobsStorage              = ""
    AzureWebJobsStorage__accountName = azurerm_storage_account.functions.name
    AzureWebJobsStorage__credential  = "managedidentity"
    KITCHEN_ENVIRONMENT              = var.environment
    # Where the API reads its secrets (Plaid and others), with its managed identity.
    KITCHEN_KEY_VAULT_URI = azurerm_key_vault.this.vault_uri

    # Sign-in (card F4). The API accepts Entra access tokens for the kitchen's app
    # registration and lets in only the household's members. Their object IDs stay out
    # of git and of the public Actions logs: they are a Key Vault secret you add by hand.
    KITCHEN_AUTH_TENANT_ID    = data.azurerm_client_config.current.tenant_id
    KITCHEN_AUTH_CLIENT_ID    = var.auth_client_id
    KITCHEN_HOUSEHOLD_MEMBERS = "@Microsoft.KeyVault(VaultName=${azurerm_key_vault.this.name};SecretName=${local.household_members_secret})"
    # Which app the token was issued to (card SEC5): REST routes take only the web app's client
    # (KITCHEN_AUTH_CLIENT_ID) and /api/mcp only Claude's connector, kitchen-claude-<env>
    # (ADR-32). Empty until that registration exists, and /api/mcp refuses everyone till then.
    KITCHEN_MCP_CLIENT_ID = var.mcp_client_id

    # Bank sync through Plaid (card $2, ADR-27). Sandbox in Dev, Production in Prod; the keys
    # and the ntfy alert topic are secrets you add by hand to the main vault (infra/README.md).
    PLAID_ENV                = var.plaid_environment
    PLAID_CLIENT_ID          = "@Microsoft.KeyVault(VaultName=${azurerm_key_vault.this.name};SecretName=plaid-client-id)"
    PLAID_SECRET             = "@Microsoft.KeyVault(VaultName=${azurerm_key_vault.this.name};SecretName=plaid-secret)"
    KITCHEN_ALERT_NTFY_TOPIC = "@Microsoft.KeyVault(VaultName=${azurerm_key_vault.this.name};SecretName=ntfy-topic)"
    # Where the API writes each bank connection's Plaid access token (see the token vault below).
    KITCHEN_TOKEN_VAULT_NAME = azurerm_key_vault.tokens.name

    # The app database, which the API signs in to with its managed identity (no password).
    # The migration step makes that identity a database user (packages/db, apiUser.ts).
    SQL_SERVER   = azurerm_mssql_server.this.fully_qualified_domain_name
    SQL_DATABASE = azapi_resource.app_database.name
  }

  site_config {
    minimum_tls_version = "1.2"
    # Sends the Functions logs (context.log and context.error) and request traces here.
    # The connection string names the resource and its ingestion key, which only lets
    # someone send telemetry, not read it; Microsoft doesn't treat it as a secret.
    application_insights_connection_string = azurerm_application_insights.api.connection_string
  }

  tags = local.tags

  lifecycle {
    # CORS is set by azapi_resource_action.api_cors below.
    ignore_changes = [site_config[0].cors]
  }
}

# Static Web Apps Free can't link its own Functions app, so the web app calls the
# API's own hostname directly and the API allows that origin. This is a separate
# PATCH because azurerm fails a first apply when the CORS origins aren't known
# until the web app exists ("site_config[0].cors: block count changed from 0 to 1").
resource "azapi_resource_action" "api_cors" {
  type        = "Microsoft.Web/sites/config@2023-12-01"
  resource_id = "${azurerm_function_app_flex_consumption.api.id}/config/web"
  method      = "PATCH"

  body = {
    properties = {
      cors = {
        allowedOrigins     = concat(["https://${azurerm_static_web_app.web.default_host_name}"], local.local_origins)
        supportCredentials = false
      }
    }
  }
}

# The client (application) ID of the API's system-assigned identity. azurerm only exposes
# its object ID, but a database user created by SID needs the client ID (the migration step,
# packages/db/src/apiUser.ts). Reading it needs no Microsoft Graph permission.
data "azapi_resource" "api_identity" {
  type                   = "Microsoft.ManagedIdentity/identities@2023-01-31"
  name                   = "default"
  parent_id              = azurerm_function_app_flex_consumption.api.id
  response_export_values = ["properties.clientId"]
}

# --- Logs --------------------------------------------------------------------

# Where the API's logs go. Pay-as-you-go: the first 5 GB a month are free across the
# billing account, so Dev and Prod share it. The daily caps (0.05 GB, about 1.5 GB a month
# per environment, 3 GB for both) stop ingestion before that runs out. 30 days of
# retention is included at no charge.
resource "azurerm_log_analytics_workspace" "this" {
  name                = "log-kitchen-${var.environment}-${local.suffix}"
  resource_group_name = var.resource_group_name
  location            = var.location
  sku                 = "PerGB2018"
  retention_in_days   = 30
  daily_quota_gb      = 0.05
  tags                = local.tags
}

resource "azurerm_application_insights" "api" {
  name                 = "appi-kitchen-${var.environment}-${local.suffix}"
  resource_group_name  = var.resource_group_name
  location             = var.location
  workspace_id         = azurerm_log_analytics_workspace.this.id
  application_type     = "Node.JS"
  retention_in_days    = 30
  daily_data_cap_in_gb = 0.05
  tags                 = local.tags
}

resource "azurerm_role_assignment" "api_storage" {
  scope                = azurerm_storage_account.functions.id
  role_definition_name = "Storage Blob Data Owner"
  principal_id         = azurerm_function_app_flex_consumption.api.identity[0].principal_id
  principal_type       = "ServicePrincipal"
}

# --- Secrets -----------------------------------------------------------------

# Holds the app's secrets, such as the Plaid keys (infra/README.md lists them).
# Terraform never sees their values: they are added by hand.
resource "azurerm_key_vault" "this" {
  name                       = "kv-kitchen-${var.environment}-${local.suffix}"
  resource_group_name        = var.resource_group_name
  location                   = var.location
  tenant_id                  = data.azurerm_client_config.current.tenant_id
  sku_name                   = "standard"
  rbac_authorization_enabled = true
  soft_delete_retention_days = 7
  purge_protection_enabled   = var.key_vault_purge_protection
  tags                       = local.tags
}

resource "azurerm_role_assignment" "api_key_vault" {
  scope                = azurerm_key_vault.this.id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_function_app_flex_consumption.api.identity[0].principal_id
  principal_type       = "ServicePrincipal"
}

# The warehouse identity (kitchen-github-<env>-warehouse, card W1) reads the ntfy topic when
# the nightly dbt build fails, and no other secret: the role is scoped to that one secret,
# not the vault, which also holds the Plaid keys and household-members. Its database access
# comes from the migration step instead (packages/db/sql/warehouse-builder.sql).
resource "azurerm_role_assignment" "warehouse_alert_topic" {
  count = var.warehouse_identity_object_id != "" ? 1 : 0

  scope                = "${azurerm_key_vault.this.id}/secrets/ntfy-topic"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = var.warehouse_identity_object_id
  principal_type       = "ServicePrincipal"
}

# Holds only the Plaid access tokens the API writes when a bank is connected (card $2). It is
# a vault of its own so the API's write access can't reach the main vault: a bug or a
# compromise that could write there could change household-members and let anyone in.
# "-t" keeps the name within Key Vault's 24 characters (kv-kitchen-prod-abc123-t is 24).
resource "azurerm_key_vault" "tokens" {
  name                       = "kv-kitchen-${var.environment}-${local.suffix}-t"
  resource_group_name        = var.resource_group_name
  location                   = var.location
  tenant_id                  = data.azurerm_client_config.current.tenant_id
  sku_name                   = "standard"
  rbac_authorization_enabled = true
  purge_protection_enabled   = var.key_vault_purge_protection
  tags                       = local.tags
}

resource "azurerm_role_assignment" "api_token_vault" {
  scope                = azurerm_key_vault.tokens.id
  role_definition_name = "Key Vault Secrets Officer"
  principal_id         = azurerm_function_app_flex_consumption.api.identity[0].principal_id
  principal_type       = "ServicePrincipal"
}

# --- Key Vault audit (card SEC7) -------------------------------------------------
# Every vault operation (who read which secret, from where, allowed or refused) goes to
# the environment's Log Analytics workspace, so a read of a Plaid access token by anyone
# but the API is on record and raises the alert below. Only AuditEvent, no metrics: the
# workspace's daily cap is small and a few hundred audit rows a day are a few hundred KB.
# Retention is the workspace's free 30 days. If the cap is reached, ingestion (audit
# included) stops until the next day; infra/README.md, "Key Vault audit", says how to check.

locals {
  audited_vaults = {
    main   = azurerm_key_vault.this.id
    tokens = azurerm_key_vault.tokens.id
  }
}

resource "azurerm_monitor_diagnostic_setting" "key_vault_audit" {
  for_each = local.audited_vaults

  name                       = "audit-to-log-analytics"
  target_resource_id         = each.value
  log_analytics_workspace_id = azurerm_log_analytics_workspace.this.id

  enabled_log {
    category = "AuditEvent"
  }
}

# Emails the address in security_alert_email (a GitHub Environment secret, never in git).
# Email only, never ntfy: the ntfy topic is a secret the app itself can read, so an
# intruder who has the app could watch or drown that channel.
resource "azurerm_monitor_action_group" "security_email" {
  # Whether an address is set isn't secret; the address is.
  count = nonsensitive(var.security_alert_email != "") ? 1 : 0

  name                = "ag-kitchen-${var.environment}-security"
  resource_group_name = var.resource_group_name
  short_name          = "kitchen-sec"
  tags                = local.tags

  email_receiver {
    name                    = "security-email"
    email_address           = var.security_alert_email
    use_common_alert_schema = true
  }
}

# Fires on any SecretGet or SecretBackup (both return a secret's value) in the token vault
# whose caller isn't the API's managed identity:
# Adam reading a token by hand, a deploy identity that has found a way in, or anyone else.
# Refused reads count too. It looks back 30 minutes every 15, so a late-arriving audit row
# isn't missed (a read may then be reported twice). The caller's object ID is in one of two
# columns depending on the token, and AzureDiagnostics creates columns only once data
# arrives, hence column_ifexists. Cost: one log alert rule at 15-minute frequency, about
# $0.50 a month at Azure's list price; the first 1,000 alert emails a month are free.
resource "azurerm_monitor_scheduled_query_rules_alert_v2" "token_vault_read" {
  name                 = "alert-kitchen-${var.environment}-token-vault-read"
  display_name         = "Kitchen ${var.environment}: token vault read by someone other than the API"
  description          = "A Plaid access token in ${azurerm_key_vault.tokens.name} was read (SecretGet or SecretBackup) by a caller other than the API's managed identity. Look at the Key Vault audit rows in Log Analytics (infra/README.md, \"Key Vault audit\")."
  resource_group_name  = var.resource_group_name
  location             = var.location
  scopes               = [azurerm_log_analytics_workspace.this.id]
  severity             = 1
  evaluation_frequency = "PT15M"
  window_duration      = "PT30M"
  # The AzureDiagnostics table appears in the workspace only after the first audit row,
  # so on the first apply the query can't be checked yet.
  skip_query_validation   = true
  auto_mitigation_enabled = false
  tags                    = local.tags

  criteria {
    query                   = <<-KQL
      AzureDiagnostics
      | where ResourceProvider == "MICROSOFT.KEYVAULT"
      | where _ResourceId =~ "${lower(azurerm_key_vault.tokens.id)}"
      | where OperationName in ("SecretGet", "SecretBackup")
      | extend CallerObjectId = tolower(coalesce(
          tostring(column_ifexists("identity_claim_oid_g", "")),
          tostring(column_ifexists("identity_claim_http_schemas_microsoft_com_identity_claims_objectidentifier_g", ""))))
      | where CallerObjectId != "${lower(azurerm_function_app_flex_consumption.api.identity[0].principal_id)}"
    KQL
    time_aggregation_method = "Count"
    operator                = "GreaterThan"
    threshold               = 0

    failing_periods {
      minimum_failing_periods_to_trigger_alert = 1
      number_of_evaluation_periods             = 1
    }
  }

  dynamic "action" {
    for_each = azurerm_monitor_action_group.security_email
    content {
      action_groups = [action.value.id]
    }
  }
}

# --- Timer watchdog (card $7) ------------------------------------------------------
# A timer that never runs sends no ntfy alert, so a stopped daily timer went unnoticed for two
# weeks. This rule doesn't depend on the app: once an hour it asks Application Insights for a
# successful run of each daily timer in the last 26 hours (a day plus slack) and emails, through
# the security action group, the timers that have none. The weekly receiptReminder isn't
# covered: a log alert can look back at most two days. Stateful, so it emails once when a timer
# stops and once when it runs again. If the workspace's daily cap is hit, runs aren't logged
# and the watchdog fires too, which is worth knowing as well. Request telemetry is kept out of
# sampling (apps/api/host.json), so a run is never sampled away.
# Cost: one log alert rule at an hourly frequency, about $0.50 a month at Azure's list price.

locals {
  daily_timers = ["bankSync", "pantrySnapshot"]
}

resource "azurerm_monitor_scheduled_query_rules_alert_v2" "timers_stopped" {
  name                 = "alert-kitchen-${var.environment}-timers-stopped"
  display_name         = "Kitchen ${var.environment}: a daily timer hasn't run for 26 hours"
  description          = "No successful run of a daily timer (${join(", ", local.daily_timers)}) in ${azurerm_application_insights.api.name} for 26 hours. Bank transactions or pantry snapshots are going stale. Look for the host's storage errors in Application Insights (infra/README.md, \"Timer watchdog\")."
  resource_group_name  = var.resource_group_name
  location             = var.location
  scopes               = [azurerm_application_insights.api.id]
  severity             = 2
  evaluation_frequency = "PT1H"
  # The longest window allowed; the query itself looks back 26 hours.
  window_duration         = "P2D"
  auto_mitigation_enabled = true
  tags                    = local.tags

  criteria {
    query                   = <<-KQL
      datatable(Timer: string) [${join(", ", [for t in local.daily_timers : "\"${t}\""])}]
      | join kind=leftouter (
          requests
          | where timestamp > ago(26h)
          | where success == true
          | summarize Runs = count() by Timer = name
        ) on Timer
      | where isnull(Runs)
      | project Timer
    KQL
    time_aggregation_method = "Count"
    operator                = "GreaterThan"
    threshold               = 0

    dimension {
      name     = "Timer"
      operator = "Include"
      values   = ["*"]
    }

    failing_periods {
      minimum_failing_periods_to_trigger_alert = 1
      number_of_evaluation_periods             = 1
    }
  }

  dynamic "action" {
    for_each = azurerm_monitor_action_group.security_email
    content {
      action_groups = [action.value.id]
    }
  }
}

# --- App database ------------------------------------------------------------

resource "azurerm_mssql_server" "this" {
  name                = "sql-kitchen-${var.environment}-${local.suffix}"
  resource_group_name = var.resource_group_name
  location            = var.location
  version             = "12.0"
  minimum_tls_version = "1.2"
  tags                = local.tags

  # Entra ID sign-in only, so no SQL password exists. The API signs in with its
  # managed identity once a migration creates its database user.
  azuread_administrator {
    login_username              = var.sql_admin.login_username
    object_id                   = var.sql_admin.object_id
    tenant_id                   = data.azurerm_client_config.current.tenant_id
    azuread_authentication_only = true
  }
}

# 0.0.0.0 is Azure's special rule for "allow Azure services". Nothing else is let in;
# add your own IP by hand when you need direct access, and remove it afterwards.
resource "azurerm_mssql_firewall_rule" "azure_services" {
  name             = "AllowAzureServices"
  server_id        = azurerm_mssql_server.this.id
  start_ip_address = "0.0.0.0"
  end_ip_address   = "0.0.0.0"
}

# GitHub-hosted runners aren't always on Azure, so every job that connects adds a rule for
# its own runner's IP, gh-<run>-<attempt>-<time>, and removes it when it ends
# (infra/scripts/sql-firewall.sh, card F7). The deploy identities can as Contributor. The
# backup and warehouse identities get the bootstrap's custom role, which can only read,
# add and delete firewall rules, on this server only.
resource "azurerm_role_assignment" "sql_firewall_rules" {
  for_each = {
    for job, id in {
      backup    = var.backup_identity_object_id
      warehouse = var.warehouse_identity_object_id
    } : job => id if id != ""
  }

  scope = azurerm_mssql_server.this.id
  # Kitchen SQL firewall rules, defined in infra/bootstrap with this fixed ID.
  role_definition_id = "/subscriptions/${data.azurerm_client_config.current.subscription_id}/providers/Microsoft.Authorization/roleDefinitions/336c2321-6f7f-4c93-9fad-8bb6cc4fc095"
  principal_id       = each.value
  principal_type     = "ServicePrincipal"
}

# azurerm has no setting for the free offer, so the database is created through the
# ARM API directly. The free-limit behaviour is fixed at creation: AutoPause pauses
# the database for the rest of the month instead of billing.
resource "azapi_resource" "app_database" {
  type      = "Microsoft.Sql/servers/databases@2023-08-01"
  name      = "sqldb-kitchen-app"
  parent_id = azurerm_mssql_server.this.id
  location  = var.location
  tags      = local.tags

  body = {
    sku = {
      name     = "GP_S_Gen5"
      tier     = "GeneralPurpose"
      family   = "Gen5"
      capacity = 2
    }
    properties = {
      useFreeLimit                     = true
      freeLimitExhaustionBehavior      = "AutoPause"
      maxSizeBytes                     = 34359738368 # 32 GB, the free limit
      autoPauseDelay                   = 60
      minCapacity                      = 0.5
      requestedBackupStorageRedundancy = "Local"
      zoneRedundant                    = false
    }
  }
}

# --- Database exports (card S2) ------------------------------------------------
# Point-in-time restore is the first line of defence (7 days on the free offer), but
# those backups go when the server does. A weekly export (.github/workflows/backup-prod.yml)
# keeps a copy here, apart from the database. Restore steps: infra/README.md, "Backups".

resource "azurerm_storage_account" "exports" {
  count = var.database_exports ? 1 : 0

  name                            = "stkitchenbak${var.environment}${local.suffix}"
  resource_group_name             = var.resource_group_name
  location                        = var.location
  account_tier                    = "Standard"
  account_replication_type        = "LRS"
  min_tls_version                 = "TLS1_2"
  allow_nested_items_to_be_public = false
  # Entra ID only: the backup job writes with its role assignment, never an account key.
  shared_access_key_enabled = false
  tags                      = merge(local.tags, { purpose = "database-exports" })

  blob_properties {
    # The backup job keeps the newest 8 exports and deletes older ones. A deleted or
    # overwritten export survives as a version (cleaned up by the policy below) and as a
    # soft-deleted blob, and the job's role can't delete versions.
    versioning_enabled = true

    delete_retention_policy {
      days = 30
    }

    container_delete_retention_policy {
      days = 30
    }
  }

  lifecycle {
    # Holds Prod's only copies of the database that outlive the server. Removing it takes
    # deleting this line first, on purpose.
    prevent_destroy = true
  }
}

resource "azurerm_storage_container" "exports" {
  count = var.database_exports ? 1 : 0

  name                  = "database-exports"
  storage_account_id    = azurerm_storage_account.exports[0].id
  container_access_type = "private"
}

# Versions left behind when the job prunes or overwrites an export are deleted 30 days
# later, so storage stays at about 8 exports.
resource "azurerm_storage_management_policy" "exports" {
  count = var.database_exports ? 1 : 0

  storage_account_id = azurerm_storage_account.exports[0].id

  rule {
    name    = "expire-old-export-versions"
    enabled = true

    filters {
      blob_types   = ["blockBlob"]
      prefix_match = ["${azurerm_storage_container.exports[0].name}/"]
    }

    actions {
      version {
        delete_after_days_since_creation = 30
      }
    }
  }
}

# The backup identity (kitchen-github-<env>-backup) may add, read and delete exports in
# this one container. Storage Blob Data Contributor can't delete blob versions or turn off
# soft delete, so it can't destroy the history either.
resource "azurerm_role_assignment" "exports_backup_identity" {
  count = var.database_exports && var.backup_identity_object_id != "" ? 1 : 0

  scope                = azurerm_storage_container.exports[0].id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = var.backup_identity_object_id
  principal_type       = "ServicePrincipal"
}
