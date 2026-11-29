-- Grocery spend against the meal plan, per week (card W2b). Weeks run Monday to Sunday, as the
-- meal plan's week view does. One row per week with a planned meal or any Groceries spend.
--
-- The plan side: a planned meal costs its recipe's cost per serving from mart_recipe_cost
-- (recipe cost is calculated only there, ADR-28) times the servings planned. planned_cost is
-- shown only when every meal that week has a cost; otherwise the week is missing, and
-- costed_meals_cost is what the meals with a cost add up to.
-- The spend side: Groceries spend as mart_monthly_spend_by_category counts it (by posted date,
-- only a split's Groceries part), in the category named Groceries, as the app finds it.
with planned as (
    select
        p.household_id,
        {{ week_start('p.plan_date') }} as week_start,
        p.servings,
        r.cost_status,
        r.cost_per_serving_cents * p.servings as cost_cents,
        r.price_date
    from {{ ref('stg_planned_meals') }} p
    left join {{ ref('mart_recipe_cost') }} r on r.recipe_id = p.recipe_id
),

plan_weeks as (
    select
        household_id,
        week_start,
        count(*) as planned_meal_count,
        sum(servings) as planned_servings,
        sum(case when cost_cents is not null then 1 else 0 end) as costed_meal_count,
        sum(case when cost_cents is null then 1 else 0 end) as uncosted_meal_count,
        sum(case when cost_cents is not null and cost_status = 'estimated' then 1 else 0 end) as estimated_meal_count,
        sum(coalesce(cost_cents, 0)) as costed_meals_cost_cents,
        min(case when cost_cents is not null then price_date end) as price_date
    from planned
    group by household_id, week_start
),

grocery_weeks as (
    select
        household_id,
        {{ week_start('posted_on') }} as week_start,
        sum(case when amount_cents < 0 then -amount_cents else 0 end) as money_out_cents,
        sum(case when amount_cents > 0 then amount_cents else 0 end) as refund_cents,
        -sum(amount_cents) as spend_cents
    from {{ ref('int_money_spending_parts') }}
    where category_name = N'Groceries'
    group by household_id, {{ week_start('posted_on') }}
),

weeks as (
    select household_id, week_start from plan_weeks
    union
    select household_id, week_start from grocery_weeks
),

combined as (
    select
        w.household_id,
        w.week_start,
        coalesce(p.planned_meal_count, 0) as planned_meal_count,
        coalesce(p.planned_servings, 0) as planned_servings,
        coalesce(p.costed_meal_count, 0) as costed_meal_count,
        coalesce(p.uncosted_meal_count, 0) as uncosted_meal_count,
        case
            when p.week_start is null then 'no_plan'
            when p.uncosted_meal_count > 0 then 'missing'
            when p.estimated_meal_count > 0 then 'estimated'
            else 'complete'
        end as plan_cost_status,
        case
            when p.week_start is null then 0
            when p.uncosted_meal_count = 0 then p.costed_meals_cost_cents
        end as planned_cost_cents,
        coalesce(p.costed_meals_cost_cents, 0) as costed_meals_cost_cents,
        p.price_date,
        coalesce(g.money_out_cents, 0) as grocery_money_out_cents,
        coalesce(g.refund_cents, 0) as grocery_refund_cents,
        coalesce(g.spend_cents, 0) as grocery_spend_cents
    from weeks w
    left join plan_weeks p on p.household_id = w.household_id and p.week_start = w.week_start
    left join grocery_weeks g on g.household_id = w.household_id and g.week_start = w.week_start
)

select
    household_id,
    week_start,
    dateadd(day, 6, week_start) as week_end,
    planned_meal_count,
    planned_servings,
    costed_meal_count,
    uncosted_meal_count,
    plan_cost_status,
    cast(planned_cost_cents as decimal(19, 4)) as planned_cost_cents,
    {{ cents_to_dollars('planned_cost_cents') }} as planned_cost,
    cast(costed_meals_cost_cents as decimal(19, 4)) as costed_meals_cost_cents,
    price_date,
    cast(grocery_money_out_cents as bigint) as grocery_money_out_cents,
    cast(grocery_refund_cents as bigint) as grocery_refund_cents,
    cast(grocery_spend_cents as bigint) as grocery_spend_cents,
    {{ cents_to_dollars('grocery_spend_cents') }} as grocery_spend,
    cast(grocery_spend_cents - planned_cost_cents as decimal(19, 4)) as spend_minus_plan_cents,
    {{ cents_to_dollars('grocery_spend_cents - planned_cost_cents') }} as spend_minus_plan
from combined
