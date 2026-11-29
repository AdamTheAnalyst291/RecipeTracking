{{ config(enabled=target.name == 'fixture') }}
-- The fixture's pantry snapshots as levels by day, valued at the price each snapshot
-- recorded (card W2a): rice 1800 g x 549 / 2000 = 494.10 cents, then 1500 g = 411.75; milk at
-- 0 stock is worth nothing; eggs and flour have no price, so their stock has no value.
with expected as (
    select
        cast(snapshot_date as date) as snapshot_date,
        product_name,
        cast(base_quantity as decimal(19, 4)) as base_quantity,
        base_unit,
        cast(stock_value_cents as decimal(19, 4)) as stock_value_cents,
        cast(stock_value as decimal(19, 2)) as stock_value
    from (values
        ('2026-11-25', N'Jasmine rice 2 kg', 1800, N'g', 494.1000, 4.94),
        ('2026-11-26', N'Jasmine rice 2 kg', 1500, N'g', 411.7500, 4.12),
        ('2026-11-26', N'Whole milk 1 l', 0, N'ml', 0, 0),
        ('2026-11-25', N'Eggs, dozen', 10, N'ea', null, null),
        ('2026-11-26', N'Eggs, dozen', 6, N'ea', null, null),
        ('2026-11-25', N'Flour 5 lb', 500, N'g', null, null),
        ('2026-11-26', N'Flour 5 lb', 1000, N'g', null, null)
    ) as v (snapshot_date, product_name, base_quantity, base_unit, stock_value_cents, stock_value)
),

actual as (
    select snapshot_date, product_name, base_quantity, base_unit, stock_value_cents, stock_value
    from {{ ref('mart_pantry_daily') }}
)

select 'expected, not in the mart' as problem, e.*
from (select * from expected except select * from actual) as e
union all
select 'in the mart, not expected' as problem, a.*
from (select * from actual except select * from expected) as a
