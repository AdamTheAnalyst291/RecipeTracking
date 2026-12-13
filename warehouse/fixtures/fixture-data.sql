-- A small, made-up household with a little of every source table, for the fixture build
-- (warehouse/scripts/fixture-build.sh). Runs as the test server admin after the migrations,
-- which also seed the units and their conversions. No real data.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @home UNIQUEIDENTIFIER = '00000000-0000-0000-0000-0000000000a1';
DECLARE @g UNIQUEIDENTIFIER = (SELECT id FROM unit WHERE abbreviation = 'g');
DECLARE @ml UNIQUEIDENTIFIER = (SELECT id FROM unit WHERE abbreviation = 'ml');
DECLARE @ea UNIQUEIDENTIFIER = (SELECT id FROM unit WHERE abbreviation = 'ea');

INSERT household (id, name) VALUES (@home, N'Fixture Home');
INSERT [user] (id, household_id, entra_object_id, display_name)
VALUES ('00000000-0000-0000-0000-0000000000b1', @home, '00000000-0000-0000-0000-0000000000b2', N'Sam Fixture');

INSERT food (id, household_id, name, default_unit_id) VALUES
  ('00000000-0000-0000-0000-0000000000f1', @home, N'Rice', @g),
  ('00000000-0000-0000-0000-0000000000f2', @home, N'Milk', @ml),
  ('00000000-0000-0000-0000-0000000000f3', @home, N'Egg', @ea),
  ('00000000-0000-0000-0000-0000000000f4', @home, N'Basil', NULL);

INSERT product (id, household_id, food_id, name, unit_id, stock_quantity, is_staple, package_quantity, price_cents, price_date) VALUES
  ('00000000-0000-0000-0000-0000000000c1', @home, '00000000-0000-0000-0000-0000000000f1', N'Jasmine rice 2 kg', @g, 1500, 1, 2000, 549, '2026-11-01'),
  ('00000000-0000-0000-0000-0000000000c2', @home, '00000000-0000-0000-0000-0000000000f2', N'Whole milk 1 l', @ml, 0, 1, 1000, 299, '2026-11-20'),
  ('00000000-0000-0000-0000-0000000000c3', @home, '00000000-0000-0000-0000-0000000000f3', N'Eggs, dozen', @ea, 6, 0, NULL, NULL, NULL);

INSERT pantry_snapshot (product_id, snapshot_date, stock_quantity, unit_id, package_quantity, price_cents, price_date) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '2026-11-25', 1800, @g, 2000, 549, '2026-11-01'),
  ('00000000-0000-0000-0000-0000000000c1', '2026-11-26', 1500, @g, 2000, 549, '2026-11-01'),
  ('00000000-0000-0000-0000-0000000000c2', '2026-11-26', 0, @ml, 1000, 299, '2026-11-20'),
  ('00000000-0000-0000-0000-0000000000c3', '2026-11-26', 6, @ea, NULL, NULL, NULL);

INSERT recipe (id, household_id, name, servings, total_minutes, source_url, source_credit) VALUES
  ('00000000-0000-0000-0000-0000000000d1', @home, N'Pad kra pao กะเพรา', 2, 25, N'https://example.com/pad-kra-pao', N'Example Kitchen'),
  ('00000000-0000-0000-0000-0000000000d2', @home, N'Crème brûlée', 4, NULL, NULL, NULL);
INSERT recipe_tag (recipe_id, tag) VALUES
  ('00000000-0000-0000-0000-0000000000d1', N'Thai'),
  ('00000000-0000-0000-0000-0000000000d1', N'weeknight'),
  ('00000000-0000-0000-0000-0000000000d2', N'dessert');
INSERT recipe_ingredient (recipe_id, household_id, position, food_id, quantity, unit_id, note) VALUES
  ('00000000-0000-0000-0000-0000000000d1', @home, 1, '00000000-0000-0000-0000-0000000000f1', 300, @g, NULL),
  ('00000000-0000-0000-0000-0000000000d1', @home, 2, '00000000-0000-0000-0000-0000000000f3', 2, @ea, N'fried'),
  ('00000000-0000-0000-0000-0000000000d1', @home, 3, '00000000-0000-0000-0000-0000000000f4', NULL, NULL, N'a handful'),
  ('00000000-0000-0000-0000-0000000000d2', @home, 1, '00000000-0000-0000-0000-0000000000f2', 500, @ml, NULL),
  ('00000000-0000-0000-0000-0000000000d2', @home, 2, '00000000-0000-0000-0000-0000000000f3', 5, @ea, N'yolks only');
INSERT recipe_step (recipe_id, position, instruction) VALUES
  ('00000000-0000-0000-0000-0000000000d1', 1, N'Cook the rice.'),
  ('00000000-0000-0000-0000-0000000000d1', 2, N'Stir-fry, then top with a fried egg.'),
  ('00000000-0000-0000-0000-0000000000d2', 1, N'Bake in a water bath, chill, torch the sugar.');

INSERT planned_meal (household_id, plan_date, meal_slot, recipe_id, servings) VALUES
  (@home, '2026-11-30', 'dinner', '00000000-0000-0000-0000-0000000000d1', 2),
  (@home, '2026-12-01', 'snack', '00000000-0000-0000-0000-0000000000d2', 4);

-- The second cook's recipe was deleted afterwards, so its recipe_id is empty.
INSERT cooked_event (household_id, recipe_id, recipe_name, servings_made, cooked_at) VALUES
  (@home, '00000000-0000-0000-0000-0000000000d1', N'Pad kra pao กะเพรา', 2, '2026-11-24T19:30:00'),
  (@home, NULL, N'Old soup', 1.5, '2026-11-20T12:00:00');

INSERT shopping_list (id, household_id, start_date, end_date)
VALUES ('00000000-0000-0000-0000-0000000000e1', @home, '2026-11-30', '2026-12-06');
INSERT shopping_list_item (list_id, household_id, food_id, name, quantity, unit_id, source, checked) VALUES
  ('00000000-0000-0000-0000-0000000000e1', @home, '00000000-0000-0000-0000-0000000000f2', N'Milk', 500, @ml, 'plan', 0),
  ('00000000-0000-0000-0000-0000000000e1', @home, NULL, N'Paper towels', NULL, NULL, 'manual', 1);

INSERT money_account (id, household_id, name, mask)
VALUES ('00000000-0000-0000-0000-000000000101', @home, N'Checking', N'0000');
INSERT money_category (id, household_id, name, kind) VALUES
  ('00000000-0000-0000-0000-000000000201', @home, N'Groceries', 'spending'),
  ('00000000-0000-0000-0000-000000000202', @home, N'Household', 'spending'),
  ('00000000-0000-0000-0000-000000000203', @home, N'Transfers', 'not-spending');
INSERT money_rule (household_id, position, field, match_type, pattern, category_id)
VALUES (@home, 1, 'payee', 'contains', N'Grocer', '00000000-0000-0000-0000-000000000201');

-- One categorized by a rule, one by hand, one split across two categories, one uncategorized.
INSERT money_transaction (id, household_id, account_id, posted_on, amount_cents, payee, description, plaid_transaction_id, category_id, category_source) VALUES
  ('00000000-0000-0000-0000-000000000301', @home, '00000000-0000-0000-0000-000000000101', '2026-11-22', -4512, N'Fixture Grocer', N'GROCER #12', N'fixture-txn-1', '00000000-0000-0000-0000-000000000201', 'rule'),
  ('00000000-0000-0000-0000-000000000302', @home, '00000000-0000-0000-0000-000000000101', '2026-11-23', -10000, N'Savings', N'TRANSFER OUT', N'fixture-txn-2', '00000000-0000-0000-0000-000000000203', 'manual'),
  ('00000000-0000-0000-0000-000000000303', @home, '00000000-0000-0000-0000-000000000101', '2026-11-24', -6000, N'Big Box', N'BIG BOX 77', NULL, NULL, NULL),
  ('00000000-0000-0000-0000-000000000304', @home, '00000000-0000-0000-0000-000000000101', '2026-11-25', 250000, N'Employer', N'PAYROLL', NULL, NULL, NULL);
INSERT money_split (transaction_id, household_id, category_id, position, amount_cents) VALUES
  ('00000000-0000-0000-0000-000000000303', @home, '00000000-0000-0000-0000-000000000201', 1, -3500),
  ('00000000-0000-0000-0000-000000000303', @home, '00000000-0000-0000-0000-000000000202', 2, -2500);

INSERT money_budget (household_id, category_id, starts_on, amount_cents) VALUES
  (@home, '00000000-0000-0000-0000-000000000201', '2026-11-01', 60000),
  (@home, '00000000-0000-0000-0000-000000000202', '2026-11-01', NULL);

-- Recipe cost (card W2a). tests/assert_fixture_recipe_costs.sql works these out by hand.
INSERT food (id, household_id, name, default_unit_id) VALUES
  ('00000000-0000-0000-0000-0000000000f5', @home, N'Flour', @g),
  ('00000000-0000-0000-0000-0000000000f6', @home, N'Lime', @ea),
  ('00000000-0000-0000-0000-0000000000f7', @home, N'Saffron', @g);

-- Lime has only a pantry price. Saffron's price of 0 must not cost it at nothing.
INSERT product (id, household_id, food_id, name, unit_id, stock_quantity, is_staple, package_quantity, price_cents, price_date) VALUES
  ('00000000-0000-0000-0000-0000000000c5', @home, '00000000-0000-0000-0000-0000000000f5', N'Flour 5 lb', @g, 1000, 0, NULL, NULL, NULL),
  ('00000000-0000-0000-0000-0000000000c6', @home, '00000000-0000-0000-0000-0000000000f6', N'Limes, bag of 4', @ea, 4, 0, 4, 100, '2026-11-18'),
  ('00000000-0000-0000-0000-0000000000c7', @home, '00000000-0000-0000-0000-0000000000f7', N'Saffron pinch', @g, 1, 0, 1, 0, '2026-11-18');

-- Jasmine rice was bought again after its 2026-11-01 price. As add_receipt does, the staple
-- took the newer price (one 1 kg package); the snapshots above keep the older one.
UPDATE product SET package_quantity = 1000, price_cents = 350, price_date = '2026-11-22'
WHERE id = '00000000-0000-0000-0000-0000000000c1';

DECLARE @kg UNIQUEIDENTIFIER = (SELECT id FROM unit WHERE abbreviation = 'kg');
DECLARE @lb UNIQUEIDENTIFIER = (SELECT id FROM unit WHERE abbreviation = 'lb');
DECLARE @cup UNIQUEIDENTIFIER = (SELECT id FROM unit WHERE abbreviation = 'cup');

-- A store spelled the short way, a discount line, a line that matched nothing and a line with
-- no package size.
INSERT receipt (id, household_id, store, receipt_date, total_cents) VALUES
  ('00000000-0000-0000-0000-000000000401', @home, N'heb', '2026-11-15', 1249),
  ('00000000-0000-0000-0000-000000000402', @home, N'Corner Market', '2026-11-22', 700);
INSERT price_ledger (receipt_id, line_no, household_id, name, quantity, price_cents, package_quantity, unit_id, food_id, product_id) VALUES
  ('00000000-0000-0000-0000-000000000401', 1, @home, N'Jasmine rice 2 kg', 1, 600, 2000, @g, '00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-000000000401', 2, @home, N'Rice coupon', 1, -50, 2000, @g, '00000000-0000-0000-0000-0000000000f1', NULL),
  ('00000000-0000-0000-0000-000000000401', 3, @home, N'Flour', 1, 399, 5, @lb, '00000000-0000-0000-0000-0000000000f5', '00000000-0000-0000-0000-0000000000c5'),
  ('00000000-0000-0000-0000-000000000401', 4, @home, N'Paper towels', 1, 200, NULL, NULL, NULL, NULL),
  ('00000000-0000-0000-0000-000000000401', 5, @home, N'Eggs', 1, 100, NULL, NULL, '00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000c3'),
  ('00000000-0000-0000-0000-000000000402', 1, @home, N'Jasmine rice 2 kg', 2, 700, 1, @kg, '00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000c1');

INSERT recipe (id, household_id, name, servings) VALUES
  ('00000000-0000-0000-0000-0000000000d3', @home, N'Lime rice pudding', 4),
  ('00000000-0000-0000-0000-0000000000d4', @home, N'Flatbread', 2),
  ('00000000-0000-0000-0000-0000000000d5', @home, N'Saffron rice', 2),
  ('00000000-0000-0000-0000-0000000000d6', @home, N'Rice, servings not said', NULL),
  ('00000000-0000-0000-0000-0000000000d7', @home, N'One whole milk', 1);
INSERT recipe_ingredient (recipe_id, household_id, position, food_id, quantity, unit_id) VALUES
  ('00000000-0000-0000-0000-0000000000d3', @home, 1, '00000000-0000-0000-0000-0000000000f1', 0.5, @kg),
  ('00000000-0000-0000-0000-0000000000d3', @home, 2, '00000000-0000-0000-0000-0000000000f2', 1, @cup),
  ('00000000-0000-0000-0000-0000000000d3', @home, 3, '00000000-0000-0000-0000-0000000000f6', 2, NULL),
  ('00000000-0000-0000-0000-0000000000d4', @home, 1, '00000000-0000-0000-0000-0000000000f5', 2, @cup),
  ('00000000-0000-0000-0000-0000000000d4', @home, 2, '00000000-0000-0000-0000-0000000000f2', 122, @g),
  ('00000000-0000-0000-0000-0000000000d5', @home, 1, '00000000-0000-0000-0000-0000000000f1', 200, @g),
  ('00000000-0000-0000-0000-0000000000d5', @home, 2, '00000000-0000-0000-0000-0000000000f7', 1, @g),
  ('00000000-0000-0000-0000-0000000000d6', @home, 1, '00000000-0000-0000-0000-0000000000f1', 100, @g),
  ('00000000-0000-0000-0000-0000000000d7', @home, 1, '00000000-0000-0000-0000-0000000000f2', 1, @ea);

INSERT cooked_event (household_id, recipe_id, recipe_name, servings_made, cooked_at) VALUES
  (@home, '00000000-0000-0000-0000-0000000000d3', N'Lime rice pudding', 4, '2026-11-18T18:00:00'),
  (@home, '00000000-0000-0000-0000-0000000000d3', N'Lime rice pudding', 2, '2026-11-21T18:00:00');

-- A clove (card K10) is its own kind of unit, so a price per each must not cost it.
DECLARE @clove UNIQUEIDENTIFIER = (SELECT id FROM unit WHERE abbreviation = 'clove');
INSERT recipe (id, household_id, name, servings) VALUES
  ('00000000-0000-0000-0000-0000000000d8', @home, N'A clove, where the price is per piece', 1);
INSERT recipe_ingredient (recipe_id, household_id, position, food_id, quantity, unit_id) VALUES
  ('00000000-0000-0000-0000-0000000000d8', @home, 1, '00000000-0000-0000-0000-0000000000f6', 1, @clove);

UPDATE recipe SET description = N'A made-up pudding.', yield_text = N'4 cups', fridge_days = 3, freezer_days = 0
WHERE id = '00000000-0000-0000-0000-0000000000d3';
INSERT recipe_note (recipe_id, position, title, body) VALUES
  ('00000000-0000-0000-0000-0000000000d3', 1, N'Make first', N'Cook the rice.');

-- Unaccounted pantry use (card W2a). During 11-25 eggs went from 10 to 6, flour was restocked,
-- and pad kra pao was cooked for 1.2 of its 2 servings.
INSERT pantry_snapshot (product_id, snapshot_date, stock_quantity, unit_id, package_quantity, price_cents, price_date) VALUES
  ('00000000-0000-0000-0000-0000000000c3', '2026-11-25', 10, @ea, NULL, NULL, NULL),
  ('00000000-0000-0000-0000-0000000000c5', '2026-11-25', 500, @g, NULL, NULL, NULL),
  ('00000000-0000-0000-0000-0000000000c5', '2026-11-26', 1000, @g, NULL, NULL, NULL);
INSERT cooked_event (household_id, recipe_id, recipe_name, servings_made, cooked_at) VALUES
  (@home, '00000000-0000-0000-0000-0000000000d1', N'Pad kra pao กะเพรา', 1.2, '2026-11-25T18:00:00');

-- Money marts (card W2b). tests/assert_fixture_monthly_spend.sql and
-- assert_fixture_grocery_spend_vs_plan.sql work these out by hand, with the money above.
-- Weeks run Monday to Sunday: 11-22 is a Sunday, 11-23, 11-30 and 12-07 are Mondays.
DECLARE @acct UNIQUEIDENTIFIER = '00000000-0000-0000-0000-000000000101';
DECLARE @groceries UNIQUEIDENTIFIER = '00000000-0000-0000-0000-000000000201';
DECLARE @household UNIQUEIDENTIFIER = '00000000-0000-0000-0000-000000000202';
DECLARE @transfers UNIQUEIDENTIFIER = '00000000-0000-0000-0000-000000000203';

-- October groceries; uncategorized money out; a grocery refund; a split with one part in a
-- not-spending category; December groceries; a categorized transfer in (never a refund); and a
-- Household refund bigger than that month's Household spending.
INSERT money_transaction (id, household_id, account_id, posted_on, amount_cents, payee, description, plaid_transaction_id, category_id, category_source) VALUES
  ('00000000-0000-0000-0000-000000000305', @home, @acct, '2026-10-31', -2000, N'Fixture Grocer', N'GROCER #12', N'fixture-txn-5', @groceries, 'rule'),
  ('00000000-0000-0000-0000-000000000306', @home, @acct, '2026-11-26', -999, N'Unknown', N'POS 4411', N'fixture-txn-6', NULL, NULL),
  ('00000000-0000-0000-0000-000000000307', @home, @acct, '2026-11-27', 1200, N'Fixture Grocer', N'GROCER REFUND', N'fixture-txn-7', @groceries, 'manual'),
  ('00000000-0000-0000-0000-000000000308', @home, @acct, '2026-11-30', -7000, N'Big Box', N'BIG BOX 77 CASHBACK', N'fixture-txn-8', NULL, NULL),
  ('00000000-0000-0000-0000-000000000309', @home, @acct, '2026-12-01', -8000, N'Fixture Grocer', N'GROCER #12', N'fixture-txn-9', @groceries, 'rule'),
  ('00000000-0000-0000-0000-000000000310', @home, @acct, '2026-12-02', 5000, N'Savings', N'TRANSFER IN', N'fixture-txn-10', @transfers, 'manual'),
  ('00000000-0000-0000-0000-000000000311', @home, @acct, '2026-12-03', 3000, N'Big Box', N'BIG BOX RETURN', N'fixture-txn-11', @household, 'manual');
INSERT money_split (transaction_id, household_id, category_id, position, amount_cents) VALUES
  ('00000000-0000-0000-0000-000000000308', @home, @groceries, 1, -4000),
  ('00000000-0000-0000-0000-000000000308', @home, @transfers, 2, -3000);

-- Groceries' budget changes from December; November's carries forward until then.
INSERT money_budget (household_id, category_id, starts_on, amount_cents) VALUES
  (@home, @groceries, '2026-12-01', 50000);

-- Planned meals besides the two above (pad kra pao 11-30, creme brulee 12-01, both with no cost):
-- week of 11-23, lime rice pudding x4 and flatbread x3; week of 11-30, lime rice pudding x2 on
-- the Sunday; week of 12-07, lime rice pudding x1 on the Monday, with no grocery spend.
INSERT planned_meal (household_id, plan_date, meal_slot, recipe_id, servings) VALUES
  (@home, '2026-11-23', 'dinner', '00000000-0000-0000-0000-0000000000d3', 4),
  (@home, '2026-11-25', 'lunch', '00000000-0000-0000-0000-0000000000d4', 3),
  (@home, '2026-12-06', 'snack', '00000000-0000-0000-0000-0000000000d3', 2),
  (@home, '2026-12-07', 'breakfast', '00000000-0000-0000-0000-0000000000d3', 1);
