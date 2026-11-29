-- Pantry level by day (card W2a): each product's stock in each day's snapshot (taken just
-- after midnight UTC), valued at the price that snapshot recorded. A day with no snapshot has
-- no rows; it can't be rebuilt. Stock with no price has no value; a price of 0 is no price.
with valued as (
    select
        *,
        case
            when price_cents > 0
                then cast(stock_quantity as float) * price_cents / cast(package_quantity as float)
        end as value_cents
    from {{ ref('stg_pantry_snapshots') }}
)

select
    s.household_id,
    s.snapshot_date,
    s.product_id,
    p.product_name,
    p.food_id,
    f.food_name,
    p.is_staple,
    s.stock_quantity,
    u.unit_abbreviation as unit,
    u.unit_kind,
    cast(cast(s.stock_quantity as float) * u.base_factor as decimal(19, 4)) as base_quantity,
    u.base_unit,
    case when s.price_cents > 0 then s.price_date end as price_date,
    cast(s.value_cents as decimal(19, 4)) as stock_value_cents,
    cast(s.value_cents / 100 as decimal(19, 2)) as stock_value
from valued s
join {{ ref('stg_products') }} p on p.product_id = s.product_id
join {{ ref('stg_foods') }} f on f.food_id = p.food_id
join {{ ref('int_unit_to_base') }} u on u.unit_id = s.unit_id
