output "static_web_app_name" {
  value = azurerm_static_web_app.web.name
}

output "web_url" {
  value = "https://${azurerm_static_web_app.web.default_host_name}"
}

output "function_app_name" {
  value = azurerm_function_app_flex_consumption.api.name
}

output "api_url" {
  value = "https://${azurerm_function_app_flex_consumption.api.default_hostname}"
}

output "function_app_principal_id" {
  description = "Object ID of the API's managed identity, used when a migration creates its database user."
  value       = azurerm_function_app_flex_consumption.api.identity[0].principal_id
}

output "function_app_client_id" {
  description = "Client (application) ID of the API's managed identity: the migration step creates the API's database user from it. Not secret."
  value       = data.azapi_resource.api_identity.output.properties.clientId
}

output "application_insights_name" {
  description = "Where the API's logs go."
  value       = azurerm_application_insights.api.name
}

output "key_vault_name" {
  value = azurerm_key_vault.this.name
}

output "token_vault_name" {
  description = "The vault holding only the Plaid access tokens the API writes (card $2)."
  value       = azurerm_key_vault.tokens.name
}

output "key_vault_uri" {
  value = azurerm_key_vault.this.vault_uri
}

output "sql_server_name" {
  value = azurerm_mssql_server.this.name
}

output "sql_server_fqdn" {
  value = azurerm_mssql_server.this.fully_qualified_domain_name
}

output "app_database_name" {
  value = azapi_resource.app_database.name
}

output "auth_client_id" {
  description = "The web app signs in with this app registration; the deploy writes it to config.json."
  value       = var.auth_client_id
}

output "tenant_id" {
  value = data.azurerm_client_config.current.tenant_id
}

output "settings" {
  description = "The choices that set this environment apart, read from the resources themselves, so an environment root's tests can check what it passed in. Nothing here is secret."
  value = {
    resource_group_name          = azurerm_key_vault.this.resource_group_name
    location                     = azurerm_mssql_server.this.location
    sql_admin_login              = azurerm_mssql_server.this.azuread_administrator[0].login_username
    sql_admin_object_id          = azurerm_mssql_server.this.azuread_administrator[0].object_id
    database_uses_free_offer     = azapi_resource.app_database.body.properties.useFreeLimit
    key_vault_purge_protection   = azurerm_key_vault.this.purge_protection_enabled
    token_vault_purge_protection = azurerm_key_vault.tokens.purge_protection_enabled
    plaid_environment            = azurerm_function_app_flex_consumption.api.app_settings["PLAID_ENV"]
    api_allowed_origins          = azapi_resource_action.api_cors.body.properties.cors.allowedOrigins
    security_alert_emailed       = length(azurerm_monitor_action_group.security_email) == 1
  }
}

output "exports_storage_account_name" {
  description = "Storage account the weekly database export writes to; empty when database_exports is off."
  value       = var.database_exports ? azurerm_storage_account.exports[0].name : ""
}

output "exports_container_name" {
  value = var.database_exports ? azurerm_storage_container.exports[0].name : ""
}

output "exports_backup_identity_principal_ids" {
  description = "Who may write the database exports: the backup identity, once it exists."
  value       = [for a in azurerm_role_assignment.exports_backup_identity : a.principal_id]
}

output "warehouse_alert_topic_reader_ids" {
  description = "Who may read the ntfy-topic secret for the warehouse build's alert: the warehouse identity, once it exists."
  value       = [for a in azurerm_role_assignment.warehouse_alert_topic : a.principal_id]
}
