import type { HttpHandler, HttpMethod } from "@azure/functions";
import { withAuth, type AuthenticatedHandler, type Challenge, type Surface } from "./auth.js";
import { bankServices } from "./bank/services.js";
import { bankAccess, budgetAccess, cookingAccess, mealPlanAccess, measuresAccess, moneyAccess, moneyToolAccess, pantryAccess, receiptAccess, receiptSplitAccess, recipeStore, shoppingListAccess } from "./database.js";
import { createCookingHandler } from "./functions/cooking.js";
import { health } from "./functions/health.js";
import { meHandler } from "./functions/me.js";
import { createMeasuresHandlers } from "./functions/measures.js";
import { createPantryHandlers } from "./functions/pantry.js";
import { createRecipeImportHandler } from "./functions/recipeImport.js";
import { createRecipeHandlers } from "./functions/recipes.js";
import { createPageFetcher } from "./recipes/import/fetchPage.js";
import { createShoppingListHandlers } from "./functions/shoppingList.js";
import { createBudgetHandlers } from "./functions/budgets.js";
import { createMoneyHandlers } from "./functions/money.js";
import { createReceiptSplitHandlers } from "./functions/receiptSplits.js";
import { createBankHandlers } from "./functions/banks.js";
import { createMcpHandlers } from "./mcp/endpoint.js";

const recipes = createRecipeHandlers(recipeStore);
const fetchPage = createPageFetcher();
const recipeImport = createRecipeImportHandler(recipeStore, fetchPage);

const pantry = createPantryHandlers(pantryAccess);
const measures = createMeasuresHandlers(measuresAccess);
const cooked = createCookingHandler(cookingAccess);

import { createMealPlanHandlers } from "./functions/mealPlan.js";

const mealPlan = createMealPlanHandlers(mealPlanAccess);
const shopping = createShoppingListHandlers(shoppingListAccess);
const money = createMoneyHandlers(moneyAccess);
const budgets = createBudgetHandlers(budgetAccess);
const receiptSplits = createReceiptSplitHandlers(receiptSplitAccess);
const banks = createBankHandlers(bankAccess, bankServices());
const mcp = createMcpHandlers({
  recipes: recipeStore,
  mealPlan: mealPlanAccess,
  pantry: pantryAccess,
  shopping: shoppingListAccess,
  cooking: cookingAccess,
  receipts: receiptAccess,
  fetchPage,
  money: moneyToolAccess(),
});

interface RouteBase {
  name: string;
  route: string;
  methods: HttpMethod[];
}

/**
 * Every API function. A household route is wrapped in the sign-in check here, so a new
 * function can't forget it; `public` is for the health check and the MCP endpoint's sign-in
 * metadata only (routes.test.ts holds that). `challenge` replaces a 401's `WWW-Authenticate`.
 * `surface` says which client may call it (auth.ts): `mcp` is Claude's connector's only, and
 * every other household route is the web app's only (card SEC5).
 */
type RouteSpec =
  | (RouteBase & { access: "public"; handler: HttpHandler })
  | (RouteBase & { access: "household"; handler: AuthenticatedHandler; surface?: Surface; challenge?: Challenge });

const specs: RouteSpec[] = [
  { name: "health", route: "health", methods: ["GET"], access: "public", handler: health },
  { name: "me", route: "me", methods: ["GET"], access: "household", handler: meHandler },
  { name: "recipes", route: "recipes", methods: ["GET", "POST"], access: "household", handler: recipes.collection },
  { name: "recipe", route: "recipes/{id}", methods: ["GET", "PUT", "DELETE"], access: "household", handler: recipes.item },
  { name: "recipeCooked", route: "recipes/{id}/cooked", methods: ["POST"], access: "household", handler: cooked },
  // Not under `recipes/`, where `recipes/{id}` would also match it.
  { name: "recipeImport", route: "recipe-import", methods: ["POST"], access: "household", handler: recipeImport },
  { name: "units", route: "units", methods: ["GET"], access: "household", handler: recipes.units },
  { name: "pantryList", route: "pantry/products", methods: ["GET"], access: "household", handler: pantry.list },
  { name: "pantryAdd", route: "pantry/products", methods: ["POST"], access: "household", handler: pantry.add },
  { name: "pantryOptions", route: "pantry/options", methods: ["GET"], access: "household", handler: pantry.options },
  { name: "pantryUpdate", route: "pantry/products/{id}", methods: ["PATCH"], access: "household", handler: pantry.update },
  // Measures that join weight, volume and count for one food (card K13, ADR-40).
  { name: "measuresInbox", route: "measures/inbox", methods: ["GET"], access: "household", handler: measures.inbox },
  { name: "measuresFood", route: "measures/foods/{id}", methods: ["PUT"], access: "household", handler: measures.measure },
  { name: "measuresReference", route: "measures/foods/{id}/reference", methods: ["PUT"], access: "household", handler: measures.reference },
  { name: "measuresChoice", route: "measures/foods/{id}/choice", methods: ["PUT"], access: "household", handler: measures.choice },
  { name: "mealPlan", route: "meal-plan", methods: ["GET", "POST"], access: "household", handler: mealPlan.collection },
  { name: "mealPlanItem", route: "meal-plan/{id}", methods: ["PATCH", "DELETE"], access: "household", handler: mealPlan.item },
  { name: "shoppingList", route: "shopping-list", methods: ["GET", "POST"], access: "household", handler: shopping.collection },
  { name: "shoppingListItems", route: "shopping-list/{id}/items", methods: ["POST"], access: "household", handler: shopping.items },
  { name: "shoppingListItem", route: "shopping-list/{id}/items/{itemId}", methods: ["PATCH", "DELETE"], access: "household", handler: shopping.item },
  // Money (card $1). No route creates transactions or changes amounts or accounts (ADR-27).
  { name: "moneyAccounts", route: "money/accounts", methods: ["GET"], access: "household", handler: money.accounts },
  { name: "moneyCategories", route: "money/categories", methods: ["GET", "POST"], access: "household", handler: money.categories },
  { name: "moneyCategory", route: "money/categories/{id}", methods: ["PATCH"], access: "household", handler: money.category },
  { name: "moneyTransactions", route: "money/transactions", methods: ["GET"], access: "household", handler: money.transactions },
  { name: "moneyTransactionCategory", route: "money/transactions/{id}/category", methods: ["PUT"], access: "household", handler: money.transactionCategory },
  { name: "moneyTransactionSplits", route: "money/transactions/{id}/splits", methods: ["PUT"], access: "household", handler: money.transactionSplits },
  { name: "moneyRules", route: "money/rules", methods: ["GET", "POST"], access: "household", handler: money.rules },
  { name: "moneyRule", route: "money/rules/{id}", methods: ["PUT", "DELETE"], access: "household", handler: money.rule },
  { name: "moneyRuleOrder", route: "money/rule-order", methods: ["PUT"], access: "household", handler: money.ruleOrder },
  { name: "moneyApplyRules", route: "money/apply-rules", methods: ["POST"], access: "household", handler: money.applyRules },
  // Receipt-matched splits (card $4). A proposal only reads; confirm only re-categorizes (ADR-27).
  { name: "moneyReceiptSplits", route: "money/receipt-splits", methods: ["GET"], access: "household", handler: receiptSplits.waiting },
  { name: "moneyReceiptSplitProposal", route: "money/receipt-splits/{id}/proposal", methods: ["POST"], access: "household", handler: receiptSplits.proposal },
  { name: "moneyReceiptSplitConfirm", route: "money/receipt-splits/{id}/confirm", methods: ["POST"], access: "household", handler: receiptSplits.confirm },
  // Monthly category budgets (card $3, ADR-27).
  { name: "moneyBudgets", route: "money/budgets", methods: ["GET"], access: "household", handler: budgets.budgets },
  { name: "moneyBudget", route: "money/budgets/{id}", methods: ["PUT"], access: "household", handler: budgets.budget },
  // Banks through Plaid (card $2). The access token stays in Key Vault; no route returns it.
  { name: "moneyBanks", route: "money/banks", methods: ["GET", "POST"], access: "household", handler: banks.banks },
  { name: "moneyBankLinkToken", route: "money/bank-link-token", methods: ["POST"], access: "household", handler: banks.linkToken },
  { name: "moneyBankSync", route: "money/bank-sync", methods: ["POST"], access: "household", handler: banks.sync },
  { name: "moneyBankSandboxResetLogin", route: "money/banks/{id}/sandbox-reset-login", methods: ["POST"], access: "household", handler: banks.sandboxResetLogin },
  // The MCP server for Claude (ADR-26): read tools (card P1), write tools (card P2) and money tools (card $5). GET and
  // DELETE answer 405, as a stateless server does. Its 401 points clients at the metadata below.
  { name: "mcp", route: "mcp", methods: ["POST", "GET", "DELETE"], access: "household", surface: "mcp", handler: mcp.mcp, challenge: mcp.challenge },
  // RFC 9728 protected resource metadata: which Entra tenant signs MCP clients in. Public by design.
  { name: "mcpMetadata", route: ".well-known/oauth-protected-resource/mcp", methods: ["GET"], access: "public", handler: mcp.metadata },
];

export const routes: (RouteBase & { access: RouteSpec["access"]; surface?: Surface; handler: HttpHandler })[] = specs.map((spec) => {
  if (spec.access === "public") return spec;
  const surface = spec.surface ?? "rest";
  return { ...spec, surface, handler: withAuth(spec.handler, undefined, { surface, challenge: spec.challenge }) };
});
