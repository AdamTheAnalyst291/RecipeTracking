# kitchen

The kitchen app: a pnpm + turbo monorepo (ADR-25) that replaced Mealie, Grocy and Actual Budget. `apps/web` is React + Vite, `apps/api` is Azure Functions on Node 24, and `packages/shared` holds types both use, and `packages/ingredient-line` holds the ingredient-line parser the recipe-from-a-website import runs, so scripts outside the API can import it as `@kitchen/ingredient-line`. From the repo root: `pnpm install`, then `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test`. CI (`.github/workflows/pull-request.yml`) runs the same on each pull request. Sign-in is Microsoft Entra, for household members only; `infra/README.md` ("Sign-in") has the one-time setup. Locally, `apps/web/public/config.json` leaves sign-in off; to try it against Dev, fill in its `auth` block with Dev's client ID and tenant ID, and don't commit them.

## Reaching the database from your laptop (the imports)

This is for running a database command from your laptop, such as the sample-transactions import below. The database doesn't normally let you in: its only Entra admin is the deploy identity, you aren't a database user, and the firewall lets in Azure services only. So for one sitting you make yourself the admin and let your laptop's address through, run the command, and put both back. It takes two windows:

- **Cloud Shell**: [shell.azure.com](https://shell.azure.com), choose **Bash**, signed in as yourself. It changes the server.
- **Laptop**: a PowerShell window at the repo root. It runs the command.

The laptop steps use `pnpm.cmd` and `az.cmd`. If you type `pnpm` or `az` and PowerShell says running scripts is disabled, use `pnpm.cmd` and `az.cmd` in their place. Don't change the execution policy.

Copy values from Cloud Shell to the laptop with copy and paste; don't retype them.

**What stops working while you are the admin:** deploys to that environment. **Don't approve or start a Deploy Prod run** (for Dev: don't merge anything) until you've finished step D. A deploy's Terraform step would make the deploy identity admin again in the middle of your sitting. The app, the bank sync and the weekly backup sign in as their own database users, so they carry on.

**Never run `az sql server ad-admin delete`.** With no admin at all, Entra sign-in stops working for the whole server, the app included.

The blocks below are written for Prod (`env=prod`). Only made-up data goes into Dev: to load [sample transactions](#sample-transactions-in-dev-card-1) there, use `env=dev` and `kitchen-github-dev` as the admin's name.

### A. Before you start

1. The change you are running against must be deployed (Prod: a **Deploy Prod** run since the last merge), and you must have signed in to that environment's app once, so your household exists.
2. **Laptop:** bring the repo up to date.

   ```powershell
   git switch main; git pull; pnpm.cmd install --frozen-lockfile
   ```

3. **Laptop:** find the address Azure will see, and copy it.

   ```powershell
   Invoke-RestMethod https://api.ipify.org
   ```

### B. Let yourself in (Cloud Shell)

4. Record who the admin is now. **Copy the name and the Id into a note**: step D puts back exactly this admin, by its Id.

   ```bash
   az account set --subscription My-VibeCode
   env=prod; rg=rg-kitchen-$env
   srv=$(az sql server list -g "$rg" --query "[0].name" -o tsv)
   az sql server ad-admin list -g "$rg" -s "$srv" --query "[0].login" -o tsv
   az sql server ad-admin list -g "$rg" -s "$srv" --query "[0].sid" -o tsv
   ```

   The first line printed is the name, the second the Id (a GUID). The name should be `kitchen-github-prod`. If it is you, an earlier sitting wasn't put back: do step 12 first (its Terraform makes the deploy identity admin again), then start here again.
5. Make yourself the admin and let your laptop in. Put the address from step 3 in the first line.

   ```bash
   ip=PASTE_THE_ADDRESS
   upn=$(az ad signed-in-user show --query userPrincipalName -o tsv)
   me=$(az ad signed-in-user show --query id -o tsv)
   az sql server ad-admin create -g "$rg" -s "$srv" --display-name "$upn" --object-id "$me"
   az sql server firewall-rule create -g "$rg" -s "$srv" -n laptop-import --start-ip-address "$ip" --end-ip-address "$ip"
   echo "SQL_SERVER=$srv.database.windows.net  tenant=$(az account show --query tenantId -o tsv)"
   ```

   Copy the last line's two values for step 6. The server name starts with `sql-kitchen-prod-` (Dev: `sql-kitchen-dev-`).

### C. Sign in on the laptop and run the command

6. **Laptop:** sign in, and point the command at the database. Paste the two values from step 5 in place of `PASTE_THE_TENANT` and `PASTE_THE_SERVER`.

   ```powershell
   az.cmd login --tenant PASTE_THE_TENANT --use-device-code
   Remove-Item Env:SQL_CONNECTION_STRING -ErrorAction SilentlyContinue
   $env:SQL_SERVER = "PASTE_THE_SERVER.database.windows.net"
   $env:SQL_DATABASE = "sqldb-kitchen-app"
   ```

   `az.cmd login` prints a code and a web address: open it, enter the code and finish the sign-in, including the second factor. If an `az.cmd` command on the laptop fails with `ConnectionResetError`, run it again: that has happened here repeatedly, and a retry is the fix.

   If `az.cmd login` fails with `AADSTS90002`, the tenant ID was mis-copied: copy it again from step 5. If the command later fails with `ENOTFOUND`, `SQL_SERVER` is wrong (for example a GUID in place of the server name): it must be `sql-kitchen-prod-....database.windows.net`, copied from step 5.

   Only if the database has more than one household, also set `$env:KITCHEN_HOUSEHOLD_ID`.
7. Run the command you came for. The first connection can take a minute or two with no output, because the free-tier database is waking up. Stopping it with Ctrl+C and running it again is safe. A new firewall rule or admin can take a few minutes to take effect, so if the first try is refused, wait five minutes and run it again.

### D. Put everything back (do this even if the command failed)

8. **Laptop:** sign out and clear the settings.

   ```powershell
   az.cmd logout
   Remove-Item Env:SQL_SERVER, Env:SQL_DATABASE, Env:KITCHEN_HOUSEHOLD_ID -ErrorAction SilentlyContinue
   ```

9. **Cloud Shell:** remove the firewall rule. If the shell timed out, run the first three lines of step 4 again first (`az account set`, `env=` and `srv=`).

   ```bash
   az sql server firewall-rule delete -g "$rg" -s "$srv" -n laptop-import
   ```

10. **Cloud Shell:** make the deploy identity the admin again, with the ID you noted in step 4.

    ```bash
    az sql server ad-admin create -g "$rg" -s "$srv" --display-name kitchen-github-$env --object-id PASTE_THE_ID_FROM_STEP_4
    ```

11. **Cloud Shell:** check. The two lines (name, then Id) must match your note exactly, and the only firewall rule should be `AllowAzureServices` (a `gh-...` rule belongs to a job running right now).

    ```bash
    az sql server ad-admin list -g "$rg" -s "$srv" --query "[0].login" -o tsv
    az sql server ad-admin list -g "$rg" -s "$srv" --query "[0].sid" -o tsv
    az sql server firewall-rule list -g "$rg" -s "$srv" --query "[].name" -o tsv
    ```

12. **Proof:** in GitHub, run **Actions → Deploy Prod → Run workflow** on `main` and approve it (for Dev, **Deploy Dev**). Its **Apply the migrations** step signs in as the deploy identity, so a green run means it's back. Its `terraform plan` shouldn't list a change to the SQL server's administrator; if it does, the apply corrects it.

## Loading USDA measures (card K13)

The app turns "12 oz of cumin in stock" into teaspoons only with a measure it can point to (ADR-40). The public source is the USDA FoodData Central tables of household measures ("1 tsp = 2.1 g"), which are CC0. `pnpm.cmd --filter @kitchen/db import:usda` loads them into the `reference_food` and `reference_measure` tables. It holds no household data, and running it again changes nothing that is already there.

1. **Download the SR Legacy file** from [fdc.nal.usda.gov/download-datasets](https://fdc.nal.usda.gov/download-datasets/) ("SR Legacy", CSV), and unzip it into its own new folder, for example `C:\usda-sr-legacy`. The command reads three files from that folder: `food.csv`, `food_portion.csv` and `measure_unit.csv`. Foundation Foods works the same way: use `usda-foundation` below.
2. **Look before loading** (this is the default: without `--write` the command only reads the files and never connects to a database): `pnpm.cmd --filter @kitchen/db import:usda -- C:\usda-sr-legacy usda-sr-legacy` reads the files and prints how many measures it would keep and why it drops the rest, Nothing is written. If it says a file has no column it expects, the USDA files changed shape: stop and tell Claude the message.
3. **Weak rows**: some SR Legacy rows rest on one or two samples. Add `--min-data-points 3` (or another number) to drop rows with fewer. The cutoff is yours to set after reading the dry run; a row that doesn't say how many samples it has is kept.
4. **Load it into Dev**: get into Dev's database with [the steps above](#reaching-the-database-from-your-laptop-the-imports) (`env=dev`), then run the same command with `--write` added, and finish with step D. Do the same for Prod after Dev looks right.
5. **What you will see:** the command sends the foods 500 at a time inside one database transaction, so from far away it takes a few minutes at most, not an hour. After each batch it prints a line such as `Loaded 500 of N foods...`, where N is the number of foods the dry run printed in "for N foods", and the last line is `Loaded N reference foods and M measures.`, where M is the dry run's volume count plus its size count. Nothing is saved until the last batch succeeds: if a batch fails, the command prints the error and the tables stay as they were. Running it again prints the same counts and changes nothing.

## Sample transactions in Dev (card $1)

Until Plaid is connected (card $2), the money screens have nothing to show. `pnpm.cmd --filter @kitchen/db import:sample-money` loads five made-up transactions on two made-up accounts (`packages/db/test-fixtures/plaid-transactions.json`) into a database, through the same import Plaid will use. Running it again updates them rather than adding copies. It refuses a server or database whose name says Prod.

1. **Get into Dev's database**: [the steps above](#reaching-the-database-from-your-laptop-the-imports) with `env=dev`, and finish with step D.
2. **Run it** from the repo root: `pnpm.cmd --filter @kitchen/db import:sample-money`, then open Money in the app: add a category and a rule, press "Run rules now", and split a transaction.
