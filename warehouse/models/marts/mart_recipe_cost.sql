-- Cost per serving of every recipe (card W2a). Recipe cost is calculated only here (ADR-28).
-- cost_status:
--   missing    an ingredient with an amount has no price, nothing at all could be priced, or
--              the recipe says no servings. A cost that can't be known is empty, never partial.
--   estimated  a typical unit conversion was used, or an ingredient with no amount is left out
--   complete   every ingredient priced in its own kind of unit
-- price_date is the oldest price the cost rests on.
with per_recipe as (
    select
        recipe_id,
        count(*) as ingredients,
        sum(case when line_status = 'no_price' then 1 else 0 end) as unpriced,
        sum(case when line_status = 'unmeasured' then 1 else 0 end) as unmeasured,
        sum(case when line_status = 'estimated' then 1 else 0 end) as converted,
        sum(case when line_status in ('priced', 'estimated') then 1 else 0 end) as costed,
        sum(coalesce(cost_cents, 0)) as cost_cents,
        min(coalesce(price_date, cast('9999-12-31' as date))) as oldest_price_date,
        max(coalesce(price_date, cast('0001-01-01' as date))) as newest_price_date
    from {{ ref('int_recipe_ingredient_costs') }}
    group by recipe_id
),

unpriced_foods as (
    select
        recipe_id,
        string_agg(cast(food_name as nvarchar(max)), N', ') within group (order by food_name) as missing_foods
    from (
        select distinct recipe_id, food_name
        from {{ ref('int_recipe_ingredient_costs') }}
        where line_status = 'no_price'
    ) as distinct_foods
    group by recipe_id
),

cooked as (
    select recipe_id, count(*) as times_cooked
    from {{ ref('stg_cooked_events') }}
    where recipe_id is not null
    group by recipe_id
),

totals as (
    select
        r.recipe_id,
        r.household_id,
        r.recipe_name,
        r.servings,
        coalesce(l.ingredients, 0) as ingredient_count,
        coalesce(l.unpriced, 0) as unpriced_ingredient_count,
        coalesce(l.unmeasured, 0) as unmeasured_ingredient_count,
        coalesce(l.converted, 0) as converted_ingredient_count,
        m.missing_foods,
        case when t.has_total = 1 then l.cost_cents end as total_cents,
        case when t.has_total = 1 then l.oldest_price_date end as price_date,
        case when t.has_total = 1 then l.newest_price_date end as newest_price_date,
        coalesce(c.times_cooked, 0) as times_cooked
    from {{ ref('stg_recipes') }} r
    left join per_recipe l on l.recipe_id = r.recipe_id
    cross apply (select case when l.unpriced = 0 and l.costed > 0 then 1 else 0 end as has_total) as t
    left join unpriced_foods m on m.recipe_id = r.recipe_id
    left join cooked c on c.recipe_id = r.recipe_id
)

select
    recipe_id,
    household_id,
    recipe_name,
    servings,
    case
        when total_cents is null or servings is null then 'missing'
        when converted_ingredient_count > 0 or unmeasured_ingredient_count > 0 then 'estimated'
        else 'complete'
    end as cost_status,
    cast(total_cents as decimal(19, 4)) as total_cost_cents,
    cast(total_cents / servings as decimal(19, 4)) as cost_per_serving_cents,
    {{ cents_to_dollars('total_cents') }} as total_cost,
    {{ cents_to_dollars('total_cents / servings') }} as cost_per_serving,
    price_date,
    newest_price_date,
    ingredient_count,
    unpriced_ingredient_count,
    unmeasured_ingredient_count,
    converted_ingredient_count,
    missing_foods,
    times_cooked
from totals
