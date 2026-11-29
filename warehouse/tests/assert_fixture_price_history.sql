{{ config(enabled=target.name == 'fixture') }}
-- Every price the fixtures hold, as the history should show it (card W2a). The coupon, the
-- unmatched line, the line with no package size and saffron's price of 0 are left out. The
-- rice staple's 11-22 pantry price only repeats the receipt line, so it appears once; its
-- 11-01 price survives in the snapshots. "heb" reads as H-E-B through the store aliases.
-- Prices are cents for the amount in grams, millilitres or pieces.
with expected as (
    select
        food_name,
        cast(price_date as date) as price_date,
        price_source,
        store_name,
        cast(price_cents as int) as price_cents,
        cast(base_quantity as decimal(19, 4)) as base_quantity
    from (values
        (N'Flour', '2026-11-15', 'receipt', N'H-E-B', 399, 2267.9619),
        (N'Lime', '2026-11-18', 'pantry', null, 100, 4),
        (N'Milk', '2026-11-20', 'pantry', null, 299, 1000),
        (N'Rice', '2026-11-01', 'pantry', null, 549, 2000),
        (N'Rice', '2026-11-15', 'receipt', N'H-E-B', 600, 2000),
        (N'Rice', '2026-11-22', 'receipt', N'Corner Market', 700, 2000)
    ) as v (food_name, price_date, price_source, store_name, price_cents, base_quantity)
),

actual as (
    select food_name, price_date, price_source, store_name, price_cents, base_quantity
    from {{ ref('mart_price_history') }}
)

select 'expected, not in the mart' as problem, e.*
from (select * from expected except select * from actual) as e
union all
select 'in the mart, not expected' as problem, a.*
from (select * from actual except select * from expected) as a
