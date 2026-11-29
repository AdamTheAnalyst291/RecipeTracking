-- What each ingredient line of a recipe costs, for the recipe's own amounts, at the food's
-- latest price. An amount with no unit is a count, as on the shopping list. A price in the
-- line's own kind of unit wins; failing that, one in another kind through a typical food unit
-- conversion (estimated). line_status:
--   priced      a price in the same kind of unit
--   estimated   a price through a food unit conversion
--   no_price    an amount, and no price that fits it
--   unmeasured  no amount ("a handful"), so nothing to price
with lines as (
    select
        i.recipe_ingredient_id,
        i.recipe_id,
        i.household_id,
        i.position,
        i.food_id,
        coalesce(u.unit_kind, 'count') as unit_kind,
        cast(i.quantity as float) * coalesce(u.base_factor, 1) as base_quantity
    from {{ ref('stg_recipe_ingredients') }} i
    left join {{ ref('int_unit_to_base') }} u on u.unit_id = i.unit_id
),

latest_prices as (
    select *
    from (
        select
            *,
            row_number() over (partition by food_id, unit_kind order by price_date desc) as recency
        from {{ ref('int_food_daily_prices') }}
    ) as dated
    where recency = 1
),

candidates as (
    select
        l.recipe_ingredient_id,
        0 as is_converted,
        p.price_date,
        p.price_source,
        p.unit_kind as price_unit_kind,
        l.base_quantity * p.cents_per_base_unit as cost_cents
    from lines l
    join latest_prices p on p.food_id = l.food_id and p.unit_kind = l.unit_kind
    union all
    select
        l.recipe_ingredient_id,
        1 as is_converted,
        p.price_date,
        p.price_source,
        p.unit_kind as price_unit_kind,
        l.base_quantity * c.base_factor * p.cents_per_base_unit as cost_cents
    from lines l
    join {{ ref('int_food_unit_conversions') }} c on c.food_id = l.food_id and c.from_kind = l.unit_kind
    join latest_prices p on p.food_id = l.food_id and p.unit_kind = c.to_kind
),

best as (
    select
        *,
        row_number() over (
            partition by recipe_ingredient_id order by is_converted, price_date desc, price_unit_kind
        ) as choice
    from candidates
    -- A line with no amount has no cost, so it keeps no price.
    where cost_cents is not null
)

select
    l.recipe_ingredient_id,
    l.recipe_id,
    l.household_id,
    l.position,
    l.food_id,
    f.food_name,
    case
        when l.base_quantity is null then 'unmeasured'
        when b.recipe_ingredient_id is null then 'no_price'
        when b.is_converted = 1 then 'estimated'
        else 'priced'
    end as line_status,
    b.cost_cents,
    b.price_date,
    b.price_source
from lines l
join {{ ref('stg_foods') }} f on f.food_id = l.food_id
left join best b on b.recipe_ingredient_id = l.recipe_ingredient_id and b.choice = 1
