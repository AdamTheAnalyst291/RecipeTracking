{{ config(enabled=target.name == 'fixture') }}
-- Stock that went down between the 11-25 and 11-26 snapshots and that cooking doesn't explain,
-- worked out by hand (card W2a). During 11-25, pad kra pao (2 servings) was cooked for 1.2
-- servings, a 0.6 share: 180 g of rice and 1.2 eggs.
--   Rice: 1800 to 1500 g, down 300; 180 explained; 120 g left over, at the latest price on or
--   before 11-25 (11-22, 0.35 cents a gram) = 42 cents.
--   Egg: 10 to 6, down 4; 1.2 explained; 2.8 left over. No egg price, so no value.
--   Flour went up (a restock), so it has no row.
with expected as (
    select
        food_name,
        cast(usage_month as date) as usage_month,
        base_unit,
        cast(stock_drop_quantity as decimal(19, 4)) as stock_drop_quantity,
        cast(explained_by_cooking_quantity as decimal(19, 4)) as explained_by_cooking_quantity,
        cast(unaccounted_quantity as decimal(19, 4)) as unaccounted_quantity,
        price_status,
        cast(unaccounted_value_cents as decimal(19, 4)) as unaccounted_value_cents,
        cast(unaccounted_value as decimal(19, 2)) as unaccounted_value,
        cast(price_date as date) as price_date
    from (values
        (N'Rice', '2026-11-01', N'g', 300, 180, 120, 'priced', 42, 0.42, '2026-11-22'),
        (N'Egg', '2026-11-01', N'ea', 4, 1.2, 2.8, 'missing', null, null, null)
    ) as v (
        food_name, usage_month, base_unit, stock_drop_quantity, explained_by_cooking_quantity,
        unaccounted_quantity, price_status, unaccounted_value_cents, unaccounted_value, price_date
    )
),

actual as (
    select
        food_name, usage_month, base_unit, stock_drop_quantity, explained_by_cooking_quantity,
        unaccounted_quantity, price_status, unaccounted_value_cents, unaccounted_value, price_date
    from {{ ref('mart_pantry_unaccounted_use') }}
)

select 'expected, not in the mart' as problem, e.*
from (select * from expected except select * from actual) as e
union all
select 'in the mart, not expected' as problem, a.*
from (select * from actual except select * from expected) as a
