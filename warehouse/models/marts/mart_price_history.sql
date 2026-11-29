-- Every price seen for a food (card W2a), with that day's price for the food. Receipt rows
-- carry the store, named through seeds/store_aliases.csv.
select
    o.household_id,
    o.food_id,
    f.food_name,
    o.price_date,
    o.price_source,
    o.store_name,
    o.product_id,
    p.product_name,
    o.receipt_id,
    o.receipt_line_no,
    o.unit_kind,
    o.base_unit,
    cast(o.base_quantity as decimal(28, 4)) as base_quantity,
    o.price_cents,
    {{ cents_to_dollars('o.price_cents') }} as price,
    cast(o.cents_per_base_unit as decimal(28, 8)) as cents_per_base_unit,
    cast(d.cents_per_base_unit as decimal(28, 8)) as daily_cents_per_base_unit
from {{ ref('int_food_price_observations') }} o
join {{ ref('stg_foods') }} f on f.food_id = o.food_id
join {{ ref('int_food_daily_prices') }} d
    on d.food_id = o.food_id and d.unit_kind = o.unit_kind and d.price_date = o.price_date
left join {{ ref('stg_products') }} p on p.product_id = o.product_id
