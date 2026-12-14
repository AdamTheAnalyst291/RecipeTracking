# Warehouse

dbt builds the `marts` schema inside the kitchen app's own Azure SQL database, from the app's own tables (ADR-28, card W1). There is no separate warehouse database and no export step.

- `models/staging/_sources.yml`: the app's tables in `dbo`, including the daily `pantry_snapshot` (card K4).
- `models/staging/stg_*.sql`: one view per source table, with renamed columns and money also in dollars. The marts in cards W2a and W2b build on these.
- `models/intermediate/`: views for the working steps: units in base units, typical food conversions, the prices seen for each food, one price per food and day, and each ingredient line's cost.
- `models/marts/`: tables. `mart_recipe_cost`, `mart_price_history`, `mart_pantry_daily` and `mart_pantry_unaccounted_use` (card W2a); `mart_monthly_spend_by_category` and `mart_grocery_spend_vs_plan_weekly` (card W2b). Every column is described.
- `seeds/`: two CSVs edited by hand. `food_unit_conversions.csv` (a cup of flour in grams) and `store_aliases.csv` (other spellings of a store). Each nightly build reloads them.
- `models/staging/_staging.yml` and `tests/`: the dbt tests. They gate every build.
- `macros/generate_schema_name.sql`: everything builds in `marts`, whatever schema a model names.
- `profiles.yml`: two targets. `fixture` is a throwaway SQL Server with a SQL login. `azure` signs in with the Azure CLI's session.
- `requirements.txt`: dbt-core and dbt-sqlserver, pinned with hashes. To change a version, edit `requirements.in` and recompile it as its header says. Dependabot bumps it monthly.

## Recipe cost

Recipe cost is calculated only in `mart_recipe_cost` (ADR-28). Anything that shows a cost reads it from there, with its `cost_status` and `price_date`.

- A food's price is its latest day with a price, for each kind of unit: receipt lines with a package size, and pantry prices that don't only repeat them. Prices of 0, discount lines (so a couponed item costs its price before the coupon) and lines with no package size don't count.
- An ingredient is priced in its own kind of unit when it can be, even if a price in another kind is newer (check `price_date`). Otherwise a typical conversion from the seed is used, and the recipe is flagged `estimated`. So is a recipe with an ingredient that has no amount.
- If an ingredient with an amount has no usable price, the status is `missing` and there is no cost at all. If only the servings are unknown, it is `missing` too: the total shows, with no cost per serving. Nothing partial or guessed is shown.
- A conversion applies only to a food whose name matches the seed's exactly (ignoring case). To cost "plain flour" by the cup, add a row.

`tests/assert_fixture_*.sql` hold the hand-worked values for the fixtures. If a seed row they rest on changes, work them out again.

## Unaccounted pantry use

`mart_pantry_unaccounted_use` is **not** measured waste. The app records nothing thrown away, so it counts stock that went down between snapshots and that cooking doesn't explain. Treat it as an upper bound: eating outside recipes, stock corrections and missed snapshots land in it too. It undercounts on restock days. A "threw it out" action in the app would let real waste replace it.

## Money marts

Spend in the marts is the app's spend (ADR-27), the one `packages/db/src/budgets.ts` shows: money out less refunds, by posted date, a split counted in each part's category, uncategorized money and not-spending categories left out. `int_money_spending_parts` holds that definition once; both money marts read it.

- `mart_monthly_spend_by_category`: spend per category and month, with the budget in force that month. `tests/assert_monthly_spend_matches_app_budgets.sql` runs a copy of the app's own query against the app tables on every build, Dev included, and fails where the two differ. If `budgets.ts` changes how it counts spend, change that copy and the intermediate model together.
- `mart_grocery_spend_vs_plan_weekly`: per Monday-to-Sunday week, the planned meals and what they cost (recipe cost per serving from `mart_recipe_cost`, times servings planned) against Groceries spend. The plan's cost is shown only when every meal that week has one; `costed_meals_cost_cents` is the part that is known. Groceries is the spending category named Groceries, as the app finds it. Food bought one week is often eaten the next, so read the difference over several weeks.

## One adapter override

`macros/sqlserver__get_drop_sql.sql` replaces the adapter's drop, which reads a catalog view only `db_owner` may read. Table models fail for the warehouse builder without it. Check it when dbt-sqlserver is bumped.

## Who can do what

The nightly build signs in as `kitchen-github-<env>-warehouse`, and the Deploy Dev migration step gives it its database rights. `packages/db/sql/warehouse-builder.sql` grants them:

- `SELECT` on `dbo`, so it can read the app tables and write none. Two things are denied: the bank connection tables (`plaid_*`) and `user.entra_object_id`.
- Ownership of `marts`, plus `CREATE TABLE` and `CREATE VIEW`. It can build, rebuild and drop objects in `marts` only, because creating in any other schema also needs `ALTER` on that schema.

`marts` is owned by the builder, not by `dbo`. That breaks the ownership chain from its views to the app's tables, so a view in `marts` can't be used to write app data. `packages/db/src/warehouseBuilder.test.ts` checks this.

One consequence for W3: a reader with `SELECT` on `marts` alone can read the marts *tables*, but not the staging *views*, because those views read `dbo` with the reader's own rights. The MCP's analytics tools should read mart tables.

## CI

- **Pull request workflow, "dbt build against fixtures"**: runs `scripts/fixture-build.sh`. It applies the migrations to a throwaway SQL Server and loads `fixtures/fixture-data.sql`. Then it runs `dbt build` twice as a login that has only the warehouse builder grants. Last, it breaks one row to prove the tests catch it.
- **Warehouse nightly** (`.github/workflows/warehouse-nightly.yml`): at 08:40 UTC it waits for the paused database to wake (`dbt debug --connection`, repeated while Azure answers error 40613), then runs `dbt build --target azure` against Dev. When a build fails it sends a phone alert through ntfy (`scripts/alert.sh`). The alert goes to the topic in the vault's `ntfy-topic` secret, the same one the bank sync uses. Its text is fixed and carries no error or run link; open the run in GitHub Actions for those. On pull requests, and from **Run workflow** with *dry run* ticked, it does a dry run instead: it installs dbt, parses the project for the Azure target, lists what would build and shows the alert, but signs in to nothing.

Setup steps for Adam are in `infra/README.md`, under "Warehouse".

## Run it locally

You need Python 3.13, the Microsoft ODBC driver for SQL Server (17 or 18), and a SQL Server container. From the repository root, in Git Bash:

```bash
python -m venv .venv-dbt && .venv-dbt/Scripts/pip install -r warehouse/requirements.in
docker run -d --name kitchen-warehouse-sql -e ACCEPT_EULA=Y -e MSSQL_SA_PASSWORD='Kitchen_Test_1!' -p 14338:1433 mcr.microsoft.com/mssql/server:2022-CU20-ubuntu-22.04
MSYS_NO_PATHCONV=1 \
SQLCMD='docker exec kitchen-warehouse-sql /opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa -P Kitchen_Test_1!' \
SQL_SERVER=localhost SQL_PORT=14338 SQL_ODBC_DRIVER='ODBC Driver 17 for SQL Server' \
DBT=.venv-dbt/Scripts/dbt bash warehouse/scripts/fixture-build.sh
```

On Windows, install from `requirements.in`, not `requirements.txt`: the hashes in `requirements.txt` are for the Linux runners. `MSYS_NO_PATHCONV=1` stops Git Bash from rewriting the container's sqlcmd path.

To build against Dev as yourself, run `az login` and then `dbt build --profiles-dir . --target azure` from `warehouse/`, with `SQL_SERVER` set. If it fails with error 40613, the database is waking up: run it again after a minute. Your own account needs database rights for that. Day to day, leave Dev's builds to the nightly workflow.
