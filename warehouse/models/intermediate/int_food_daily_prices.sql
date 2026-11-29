-- One price per food, kind of unit and day that has a price: everything paid that day over
-- everything it bought, receipts and other products' pantry prices together. Days without a
-- price have no row.
select
    household_id,
    food_id,
    unit_kind,
    base_unit,
    price_date,
    case when min(price_source) = max(price_source) then min(price_source) else 'mixed' end as price_source,
    count(*) as observation_count,
    sum(cast(price_cents as float)) / sum(base_quantity) as cents_per_base_unit
from {{ ref('int_food_price_observations') }}
group by household_id, food_id, unit_kind, base_unit, price_date
