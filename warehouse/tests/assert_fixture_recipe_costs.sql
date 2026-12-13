{{ config(enabled=target.name == 'fixture') }}
-- Recipe cost for the fixture recipes, worked out by hand (card W2a). Fails for each recipe
-- the mart gets wrong, leaves out or adds. Only the fixture target has these rows.
--
-- Latest prices, in cents: rice 700 for 2 x 1 kg on 11-22 = 0.35/g; milk 299 for 1000 ml on
-- 11-20 = 0.299/ml; lime 100 for 4 on 11-18 = 25 each; flour 399 for 5 lb (2267.96185 g) on
-- 11-15. Egg has no price, saffron's price is 0, and no milk price is per piece. 1 cup is
-- 236.5882365 ml. The seed says 1 cup of flour is 125 g and 1 cup of milk is 244 g.
--
-- d3 Lime rice pudding, 4 servings: rice 500 g = 175; milk 1 cup = 70.73988; 2 limes = 50.
--    Total 295.73988; per serving 73.93497. Oldest price used: lime, 11-18.
-- d4 Flatbread, 2 servings: flour 2 cups = 250 g = 250 x 399 / 2267.96185 = 43.98222; milk
--    122 g = half a cup = 118.29412 ml = 35.36994. Total 79.35216; per serving 39.67608.
--    Both used a typical conversion, so it is estimated. Oldest price: flour, 11-15.
-- d6 Rice with no servings: 100 g = 35 in total, but nothing to divide it by.
-- No cost at all: d1 Pad kra pao (egg unpriced; its basil has no amount), d2 Creme brulee
--    (egg), d5 Saffron rice (saffron), d7 One whole milk (a count of milk), d8 a clove of lime
--    (lime has only a price per piece).
with expected as (
    select
        cast(recipe_id as uniqueidentifier) as recipe_id,
        cost_status,
        cast(total_cost_cents as decimal(19, 4)) as total_cost_cents,
        cast(cost_per_serving_cents as decimal(19, 4)) as cost_per_serving_cents,
        cast(total_cost as decimal(19, 2)) as total_cost,
        cast(cost_per_serving as decimal(19, 2)) as cost_per_serving,
        cast(price_date as date) as price_date,
        cast(newest_price_date as date) as newest_price_date,
        unpriced_ingredient_count,
        unmeasured_ingredient_count,
        converted_ingredient_count,
        missing_foods,
        times_cooked
    from (values
        ('00000000-0000-0000-0000-0000000000d1', 'missing', null, null, null, null, null, null, 1, 1, 0, N'Egg', 2),
        ('00000000-0000-0000-0000-0000000000d2', 'missing', null, null, null, null, null, null, 1, 0, 0, N'Egg', 0),
        ('00000000-0000-0000-0000-0000000000d3', 'complete', 295.7399, 73.9350, 2.96, 0.74, '2026-11-18', '2026-11-22', 0, 0, 0, null, 2),
        ('00000000-0000-0000-0000-0000000000d4', 'estimated', 79.3522, 39.6761, 0.79, 0.40, '2026-11-15', '2026-11-20', 0, 0, 2, null, 0),
        ('00000000-0000-0000-0000-0000000000d5', 'missing', null, null, null, null, null, null, 1, 0, 0, N'Saffron', 0),
        ('00000000-0000-0000-0000-0000000000d6', 'missing', 35.0000, null, 0.35, null, '2026-11-22', '2026-11-22', 0, 0, 0, null, 0),
        ('00000000-0000-0000-0000-0000000000d7', 'missing', null, null, null, null, null, null, 1, 0, 0, N'Milk', 0),
        ('00000000-0000-0000-0000-0000000000d8', 'missing', null, null, null, null, null, null, 1, 0, 0, N'Lime', 0)
    ) as v (
        recipe_id, cost_status, total_cost_cents, cost_per_serving_cents, total_cost, cost_per_serving,
        price_date, newest_price_date, unpriced_ingredient_count, unmeasured_ingredient_count,
        converted_ingredient_count, missing_foods, times_cooked
    )
),

actual as (
    select
        recipe_id, cost_status, total_cost_cents, cost_per_serving_cents, total_cost, cost_per_serving,
        price_date, newest_price_date, unpriced_ingredient_count, unmeasured_ingredient_count,
        converted_ingredient_count, missing_foods, times_cooked
    from {{ ref('mart_recipe_cost') }}
)

-- except treats two empty values as equal, which a comparison with = would not.
select 'expected, not in the mart' as problem, e.*
from (select * from expected except select * from actual) as e
union all
select 'in the mart, not expected' as problem, a.*
from (select * from actual except select * from expected) as a
