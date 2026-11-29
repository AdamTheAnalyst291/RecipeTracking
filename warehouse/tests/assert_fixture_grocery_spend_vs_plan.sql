{{ config(enabled=target.name == 'fixture') }}
-- Grocery spend vs meal plan by week for the fixtures, worked out by hand (card W2b). Fails for
-- each week the mart gets wrong, leaves out or adds. Only the fixture target has these rows.
--
-- Weeks run Monday to Sunday. Costs per serving from mart_recipe_cost (assert_fixture_recipe_costs):
-- lime rice pudding (d3) 73.9350 cents, complete, price date 11-18; flatbread (d4) 39.6761,
-- estimated, 11-15. Pad kra pao (d1) and creme brulee (d2) have no cost.
-- Groceries spend is the same spend as mart_monthly_spend_by_category, by posted date.
--   10-26 to 11-01: no meals. Groceries 10-31 -2000: spend 2000.
--   11-16 to 11-22: no meals. Groceries 11-22 (the Sunday) -4512: spend 4512.
--   11-23 to 11-29: d3 x4 = 295.7400 and d4 x3 = 119.0283, total 414.7683, estimated, oldest
--     price 11-15. Groceries: the 11-24 split's -3500 and the 11-27 refund +1200: out 3500,
--     refunds 1200, spend 2300. Spend less plan 1885.2317.
--   11-30 to 12-06: d1 x2 and d2 x4 have no cost, d3 x2 = 147.8700, so no plan cost (missing).
--     Groceries: the 11-30 split's -4000 (its Transfers part is left out) and 12-01 -8000:
--     spend 12000.
--   12-07 to 12-13: d3 x1 = 73.9350, complete. No groceries: spend 0, less plan -73.9350.
with expected as (
    select
        cast(week_start as date) as week_start,
        cast(week_end as date) as week_end,
        planned_meal_count,
        planned_servings,
        costed_meal_count,
        uncosted_meal_count,
        plan_cost_status,
        cast(planned_cost_cents as decimal(19, 4)) as planned_cost_cents,
        cast(planned_cost as decimal(19, 2)) as planned_cost,
        cast(costed_meals_cost_cents as decimal(19, 4)) as costed_meals_cost_cents,
        cast(price_date as date) as price_date,
        cast(grocery_money_out_cents as bigint) as grocery_money_out_cents,
        cast(grocery_refund_cents as bigint) as grocery_refund_cents,
        cast(grocery_spend_cents as bigint) as grocery_spend_cents,
        cast(grocery_spend as decimal(19, 2)) as grocery_spend,
        cast(spend_minus_plan_cents as decimal(19, 4)) as spend_minus_plan_cents,
        cast(spend_minus_plan as decimal(19, 2)) as spend_minus_plan
    from (values
        ('2026-10-26', '2026-11-01', 0, 0, 0, 0, 'no_plan', 0, 0.00, 0, null, 2000, 0, 2000, 20.00, 2000, 20.00),
        ('2026-11-16', '2026-11-22', 0, 0, 0, 0, 'no_plan', 0, 0.00, 0, null, 4512, 0, 4512, 45.12, 4512, 45.12),
        ('2026-11-23', '2026-11-29', 2, 7, 2, 0, 'estimated', 414.7683, 4.15, 414.7683, '2026-11-15', 3500, 1200, 2300, 23.00, 1885.2317, 18.85),
        ('2026-11-30', '2026-12-06', 3, 8, 1, 2, 'missing', null, null, 147.8700, '2026-11-18', 12000, 0, 12000, 120.00, null, null),
        ('2026-12-07', '2026-12-13', 1, 1, 1, 0, 'complete', 73.9350, 0.74, 73.9350, '2026-11-18', 0, 0, 0, 0.00, -73.9350, -0.74)
    ) as v (
        week_start, week_end, planned_meal_count, planned_servings, costed_meal_count,
        uncosted_meal_count, plan_cost_status, planned_cost_cents, planned_cost,
        costed_meals_cost_cents, price_date, grocery_money_out_cents, grocery_refund_cents,
        grocery_spend_cents, grocery_spend, spend_minus_plan_cents, spend_minus_plan
    )
),

actual as (
    select
        week_start, week_end, planned_meal_count, planned_servings, costed_meal_count,
        uncosted_meal_count, plan_cost_status, planned_cost_cents, planned_cost,
        costed_meals_cost_cents, price_date, grocery_money_out_cents, grocery_refund_cents,
        grocery_spend_cents, grocery_spend, spend_minus_plan_cents, spend_minus_plan
    from {{ ref('mart_grocery_spend_vs_plan_weekly') }}
)

select 'expected, not in the mart' as problem, e.*
from (select * from expected except select * from actual) as e
union all
select 'in the mart, not expected' as problem, a.*
from (select * from actual except select * from expected) as a
