# Claude connector (MCP endpoint)

The API's MCP server (card P1, ADR-26) lives at `https://<api-host>/api/mcp`. It speaks Streamable HTTP, statelessly: both the 2026-07-28 protocol and the 2025 handshake that Claude's connectors use today. The money tools came with card $5.

## Tools

All act within the signed-in member's household, through the same functions and stores as the web app.

| Tool | What it does |
|---|---|
| `get_recipes` | The saved recipes, or one in full. |
| `get_meal_plan` | Seven days of planned meals. |
| `check_pantry` | Products with stock and price. |
| `get_shopping_list` | The latest shopping list. |
| `plan_meals` | Adds up to 28 meals to the plan. If any recipe id is wrong, none are added. |
| `build_shopping_list` | A new list from the plan for the given days, less what staples hold. |
| `mark_cooked` | "I made this": takes the ingredients out of pantry stock and records it. Can't be undone. |
| `add_receipt` | Saves a receipt Claude read (up to 200 lines) to the price ledger; matched staples take its price when it is newer than theirs. Says which lines weren't matched. Claude confirms the lines with you first. |
| `save_recipe` | A new recipe from a web page (the importer, which only reaches public websites) or from fields Claude read from text. Saved straight away, without the web app's check-the-draft step. Addresses are held to the rules below. |
| `search_transactions`, `get_spending_by_category`, `get_receipts_to_split` | Money reads (card $5). |
| `split_transaction` | Re-categorizes a charge by its receipt, only after you agree to the proposed split. |

## Keeping money data in (SEC4)

Recipe, receipt, page and bank text is untrusted data. Any of it can tell Claude to send what it has read, such as your transactions, to someone else's server. What stops it:

- **The rule: keep "ask before write tools" on for this connector, always** (in claude.ai **Settings → Connectors**, the Kitchen connector's tool permissions: every write tool set to ask, never "always allow"). The tool descriptions tell Claude to write only when you ask, but that is guidance, not a control. When Claude asks to run `save_recipe` with a `url`, read the address before you approve it.
- **The money tools never fetch anything.** Only `save_recipe` with a `url` reaches outside the kitchen; every other tool is marked closed-world, and a test checks it.
- **What `save_recipe` will fetch for Claude** (`apps/api/src/mcp/importUrl.ts`): only the address's origin and path. The query and fragment are never sent, and a long one is refused. It also refuses a username, a port, unusual characters, a long host or path, runs that look like base64 or hex, and more numbers than a recipe id or dated path needs. The same rules apply to a recipe's `sourceUrl`, which is kept as its origin and path, since the app shows it as a link. These rules cap what one approved call could carry; they can't stop data spelled out as words in a path (`/target-sample-grocer`), which is why the ask-first rule matters.
- **The web app's paste box** (`POST /api/recipe-import`) keeps the importer's looser rules (any public address, query included): only you type into it, and Claude can't reach it.

If an address is refused, paste it into the app's recipe import instead, or let Claude read the page and save the recipe from its text. A site whose recipe pages need a query (`?recipe=123`) loads the wrong page through Claude; use the paste box for those.

**Why the money tools aren't on a connector of their own:** Claude turns connectors on per conversation, and they are usually all on together, so a separate money connector would still sit beside `save_recipe`. Claude's own web search and fetch, outside this app, can be steered the same way. The ask-first rule covers both; a second connector would add Entra setup without closing the gap.

## How sign-in works

- **No token, or a bad one:** the endpoint answers 401 with `WWW-Authenticate: Bearer resource_metadata="https://<api-host>/api/.well-known/oauth-protected-resource/mcp", scope="https://<api-host>/api/mcp/access_as_user offline_access"`.
- **The metadata** (RFC 9728, public) names the endpoint as the resource and `https://login.microsoftonline.com/<tenant>/v2.0` as its only authorization server. Claude then reads Entra's OpenID configuration from there.
- **Claude signs Adam in through Entra** with its own pre-registered client, `kitchen-claude-<env>` (ADR-32, proposed). Entra has no dynamic client registration, and its Client ID Metadata Document preview can't issue tokens for a custom API.
- **Claude sends RFC 8707 `resource=https://<api-host>/api/mcp`.** Entra accepts it only if that URL is one of kitchen-<env>'s Application ID URIs, so step 1 below adds it.
- **The access token** is an ordinary v2 token for kitchen-<env>: `aud` is its client ID and `scp` contains `access_as_user`. The API checks it exactly as it checks the web app's (`apps/api/src/auth.ts`): tenant, audience, RS256 signature, scope, and household membership. Only Adam gets in.
- **One call a request.** A JSON-RPC batch is refused with 400, so the rate limit counts every call. A request body may be up to 256 KB.
- **Requests with an `Origin` header** (a web page) are refused with 403. Claude calls from Anthropic's servers and sends none.
- **Rate limit:** 120 calls a minute per member and per running instance; more get 429 with `Retry-After: 60`.
- **The advertised address** comes from Azure's `WEBSITE_HOSTNAME` (the app's own host name), never from the request's Host header.
- **Each client reaches only its own routes** (card SEC5). The API checks which app asked for the token (its v2 `azp`): `/api/mcp` takes only `kitchen-claude-<env>` (the `KITCHEN_MCP_CLIENT_ID` setting), and every other route takes only the web app's kitchen-<env>. So Claude's token can't call the bank or money REST routes, and the web app's token can't call `/api/mcp`. Any other app, or a token without `azp`, gets 403. Until `KITCHEN_MCP_CLIENT_ID` is set, `/api/mcp` answers 503. Only Adam's account gets in either way.
- **Merging or deploying with the connector already set up:** set `KITCHEN_MCP_CLIENT_ID` (step 5 below) on that environment first. Otherwise the connector gets 503 from that deploy until it's set and the environment is redeployed.

## Set up (one time per environment)

Run in bash (Git Bash works), signed in to the Azure CLI as the subscription owner, after the PR that adds the endpoint has deployed. For Prod, set `env=prod` and leave out the MCP Inspector redirect.

```bash
env=dev
api=$(az functionapp list -g rg-kitchen-$env --query "[0].defaultHostName" -o tsv)
mcp="https://$api/api/mcp"
kitchen=$(az ad app list --display-name kitchen-$env --query "[0].appId" -o tsv)
echo "MCP endpoint: $mcp  kitchen app: $kitchen"
```

1. **Let Entra accept the MCP address as kitchen-<env>'s resource.** This changes kitchen-<env>, the web app's registration. It keeps `api://<client id>`, which the web app asks for, and adds the MCP URL; tokens' `aud` stays the client ID, so the web app's sign-in is unaffected. Nothing else on kitchen-<env> changes.

   ```bash
   az ad app update --id "$kitchen" --identifier-uris "api://$kitchen" "$mcp"
   az ad app show --id "$kitchen" --query identifierUris
   ```

   `*.azurewebsites.net` isn't a verified domain. Per Claude's connector troubleshooting guide, citing Microsoft's identifier-URI rules, Entra accepts it for a single-tenant app that issues v2 tokens (`requestedAccessTokenVersion: 2`, set when kitchen-<env> was made). If the update is refused with a verified-domain error, stop and tell the parent session: that changes the design.

2. **Create Claude's client, `kitchen-claude-<env>`:** this tenant only, Claude's callback as a web redirect, and permission to call kitchen-<env> as you. On Dev it also gets MCP Inspector's callback as a single-page-app redirect, for testing. Copy the block as it is (the heredoc's closing `EOF` must start its line):

```bash
scope=$(az ad app show --id "$kitchen" --query "api.oauth2PermissionScopes[?value=='access_as_user'].id | [0]" -o tsv)
graph=00000003-0000-0000-c000-000000000000
offline=7427e0e9-2fba-42fe-b0c0-848c9e6a8182   # Microsoft Graph's offline_access, for refresh tokens
claude=$(az ad app create --display-name kitchen-claude-$env --sign-in-audience AzureADMyOrg --query appId -o tsv)
obj=$(az ad app show --id "$claude" --query id -o tsv)
spa='[]'; [ "$env" = dev ] && spa='["http://localhost:6274/oauth/callback"]'
cat > claude-app.json <<EOF
{
  "web": { "redirectUris": ["https://claude.ai/api/mcp/auth_callback"] },
  "spa": { "redirectUris": $spa },
  "requiredResourceAccess": [
    { "resourceAppId": "$kitchen", "resourceAccess": [{ "id": "$scope", "type": "Scope" }] },
    { "resourceAppId": "$graph", "resourceAccess": [{ "id": "$offline", "type": "Scope" }] }
  ]
}
EOF
az rest --method PATCH --uri "https://graph.microsoft.com/v1.0/applications/$obj" \
  --headers Content-Type=application/json --body @claude-app.json
rm claude-app.json
az ad sp create --id "$claude"
```

3. **Consent once, for the tenant,** so signing in shows no consent screen:

   ```bash
   az ad app permission grant --id "$claude" --api "$kitchen" --scope access_as_user
   az ad app permission grant --id "$claude" --api "$graph" --scope offline_access
   ```

4. **Make the client secret.** It expires in 6 months. The command prints it once: copy it straight into Claude's connector settings (step 6), then clear the terminal. It goes nowhere else: not Key Vault, not git, not chat.

   ```bash
   az ad app credential reset --id "$claude" --display-name claude-connector \
     --end-date "$(date -d '+6 months' +%Y-%m-%d)" --query password -o tsv
   echo "Client ID: $claude"
   ```

5. **Tell the API which client is Claude's.** The API lets only this client onto `/api/mcp`, and only the web app's onto the other routes (card SEC5). Until this is set, `/api/mcp` answers every client with 503, "Claude's connector isn't set up on this server yet." The client ID isn't secret. Set it, then rerun **Deploy Dev** (for Prod, **Deploy Prod**, and approve it) so the API gets it:

   ```bash
   gh variable set KITCHEN_MCP_CLIENT_ID --env $env --body "$claude"
   ```

6. **Add the connector in Claude** (claude.ai, **Settings → Connectors → Add custom connector**). Use the name `Kitchen (Dev)` and the URL from `echo $mcp`. Under **Authentication → OAuth client**, choose **Use your own OAuth client** and paste the client ID and secret. Then **Connect** and sign in as yourself. Then open the connector's tool permissions and set every write tool (`plan_meals`, `build_shopping_list`, `mark_cooked`, `add_receipt`, `save_recipe`, `split_transaction`) to ask before running, never "always allow" (see [Keeping money data in](#keeping-money-data-in-sec4)). The connector then works on the phone too (card P3).

## Check it with MCP Inspector (Dev)

```bash
npx @modelcontextprotocol/inspector@2.15.0
```

In Inspector, set the transport to **Streamable HTTP**, the connection type to **Via Proxy**, and the URL to `$mcp`. The endpoint refuses browser-direct calls, because they carry an `Origin` header, and it has no CORS preflight.

- **Without signing in:** **Connect** must fail with 401.
- **Signing in:** under **Authentication**, set the client ID to `$claude` and leave the secret empty: Inspector redeems the code from the browser through the SPA redirect. Set the scope to the value of `echo "$mcp/access_as_user offline_access"`. Sign in, then **List Tools**: the thirteen tools appear, and each read tool answers with your Dev data. The write tools change that data.

Not yet tried against Dev: whether Inspector's browser-side OAuth can read the metadata document. The Functions app's platform CORS, which allows only the web app, may drop the document's `Access-Control-Allow-Origin: *`. If it does, check from Claude itself (step 6) instead.

## Renewing the secret

Before the 6 months are up, rerun step 4 and paste the new secret into the connector's settings.
