-- Every price seen for a food: what was paid for how much of it, on what date. Two sources:
--   receipt  a price ledger line (card P4) that matched a food, has a package size and was
--            paid for (discount lines are below 0 and left out)
--   pantry   a product's price (card K4), current or in a daily snapshot
-- A staple takes its price from a receipt, so where a receipt has a product's price for a date,
-- that product's pantry price of the same date and kind is dropped as a repeat. A price of 0 is
-- not a price: nothing is ever costed at nothing.
with receipt_prices as (
    select
        l.household_id,
        l.food_id,
        r.receipt_date as price_date,
        'receipt' as price_source,
        l.product_id,
        l.receipt_id,
        l.receipt_line_no,
        coalesce(a.store_name collate database_default, r.store collate database_default) as store_name,
        u.unit_kind,
        u.base_unit,
        l.price_cents,
        cast(l.package_count as float) * cast(l.package_quantity as float) * u.base_factor as base_quantity
    from {{ ref('stg_price_ledger') }} l
    join {{ ref('stg_receipts') }} r on r.receipt_id = l.receipt_id
    join {{ ref('int_unit_to_base') }} u on u.unit_id = l.unit_id
    left join {{ ref('store_aliases') }} a
        on a.alias collate Latin1_General_100_CI_AS = r.store
    where l.food_id is not null and l.package_quantity is not null and l.price_cents > 0
),

-- A product's price on a date as last seen: the product itself first, then the newest snapshot.
pantry_versions as (
    select product_id, unit_id, package_quantity, price_cents, price_date, cast('9999-12-31' as date) as seen_on
    from {{ ref('stg_products') }}
    union all
    select product_id, unit_id, package_quantity, price_cents, price_date, snapshot_date as seen_on
    from {{ ref('stg_pantry_snapshots') }}
),

pantry_latest as (
    select
        *,
        row_number() over (partition by product_id, price_date order by seen_on desc) as version
    from pantry_versions
    where price_date is not null
),

pantry_prices as (
    select
        p.household_id,
        p.food_id,
        v.price_date,
        'pantry' as price_source,
        v.product_id,
        cast(null as uniqueidentifier) as receipt_id,
        cast(null as int) as receipt_line_no,
        cast(null as nvarchar(100)) as store_name,
        u.unit_kind,
        u.base_unit,
        v.price_cents,
        cast(v.package_quantity as float) * u.base_factor as base_quantity
    from pantry_latest v
    join {{ ref('stg_products') }} p on p.product_id = v.product_id
    join {{ ref('int_unit_to_base') }} u on u.unit_id = v.unit_id
    where v.version = 1 and v.price_cents > 0
),

prices as (
    select * from receipt_prices
    union all
    select * from pantry_prices q
    where not exists (
        select 1 from receipt_prices r
        where r.product_id = q.product_id and r.unit_kind = q.unit_kind and r.price_date = q.price_date
    )
)

select
    household_id,
    food_id,
    price_date,
    price_source,
    product_id,
    receipt_id,
    receipt_line_no,
    store_name,
    unit_kind,
    base_unit,
    price_cents,
    base_quantity,
    price_cents / base_quantity as cents_per_base_unit
from prices
