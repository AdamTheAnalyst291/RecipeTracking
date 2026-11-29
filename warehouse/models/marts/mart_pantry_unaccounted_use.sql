-- Stock that left the pantry without cooking to explain it, per food and month (card W2a).
-- The app records nothing thrown away, so this is NOT waste: it is an upper bound on it.
-- Eating outside recipes, stock corrections, cooks of recipes deleted or changed since, and
-- anything over a missed snapshot all land here. It also undercounts: a product restocked and
-- used in the same day shows only the net change.
--
-- A snapshot is taken just after midnight UTC, so the drop from one snapshot date to the next
-- happened from that day up to the next one. Per food: each product's decrease over that
-- stretch, less what the cooked events in it used (as "I made this" scales them), never below
-- 0. It is valued at the latest price on or before the stretch's first day. If any of a
-- month's stretches has no such price, the month's value is empty and flagged.
with snapshot_dates as (
    select household_id, snapshot_date
    from {{ ref('stg_pantry_snapshots') }}
    group by household_id, snapshot_date
),

stretches as (
    select
        household_id,
        snapshot_date as from_date,
        lead(snapshot_date) over (partition by household_id order by snapshot_date) as to_date
    from snapshot_dates
),

levels as (
    select s.household_id, s.product_id, p.food_id, s.snapshot_date, u.unit_kind, u.base_unit,
        cast(s.stock_quantity as float) * u.base_factor as base_quantity
    from {{ ref('stg_pantry_snapshots') }} s
    join {{ ref('stg_products') }} p on p.product_id = s.product_id
    join {{ ref('int_unit_to_base') }} u on u.unit_id = s.unit_id
),

drops as (
    select
        w.household_id,
        a.food_id,
        a.unit_kind,
        a.base_unit,
        w.from_date,
        w.to_date,
        sum(case when a.base_quantity > b.base_quantity then a.base_quantity - b.base_quantity else 0 end)
            as dropped
    from stretches w
    join levels a on a.household_id = w.household_id and a.snapshot_date = w.from_date
    join levels b on b.product_id = a.product_id and b.snapshot_date = w.to_date and b.unit_kind = a.unit_kind
    group by w.household_id, a.food_id, a.unit_kind, a.base_unit, w.from_date, w.to_date
),

-- What each cook used, by food, scaled as packages/db/src/cooking.ts does. A line with no unit
-- is taken as a count here (cooking.ts leaves it in stock).
cooked_use as (
    select
        e.household_id,
        i.food_id,
        coalesce(u.unit_kind, 'count') as unit_kind,
        e.cooked_on,
        cast(i.quantity as float) * coalesce(u.base_factor, 1)
            * coalesce(cast(e.servings_made as float) / r.servings, 1) as base_quantity
    from {{ ref('stg_cooked_events') }} e
    join {{ ref('stg_recipes') }} r on r.recipe_id = e.recipe_id
    join {{ ref('stg_recipe_ingredients') }} i on i.recipe_id = e.recipe_id
    left join {{ ref('int_unit_to_base') }} u on u.unit_id = i.unit_id
    where i.quantity is not null
),

cooked_in_stretch as (
    select d.food_id, d.unit_kind, d.from_date, sum(c.base_quantity) as used
    from drops d
    join cooked_use c
        on c.household_id = d.household_id
        and c.food_id = d.food_id
        and c.unit_kind = d.unit_kind
        and c.cooked_on >= d.from_date
        and c.cooked_on < d.to_date
    group by d.food_id, d.unit_kind, d.from_date
),

explained as (
    select
        d.*,
        case when coalesce(c.used, 0) < d.dropped then coalesce(c.used, 0) else d.dropped end as explained
    from drops d
    left join cooked_in_stretch c
        on c.food_id = d.food_id and c.unit_kind = d.unit_kind and c.from_date = d.from_date
    where d.dropped > 0
),

priced as (
    select
        e.*,
        round(e.dropped - e.explained, 4) as unaccounted,
        p.price_date,
        p.cents_per_base_unit
    from explained e
    outer apply (
        select top (1) price_date, cents_per_base_unit
        from {{ ref('int_food_daily_prices') }} x
        where x.food_id = e.food_id and x.unit_kind = e.unit_kind and x.price_date <= e.from_date
        order by x.price_date desc
    ) as p
),

monthly as (
    select
        household_id,
        food_id,
        unit_kind,
        base_unit,
        datefromparts(year(from_date), month(from_date), 1) as usage_month,
        sum(dropped) as dropped,
        sum(explained) as explained,
        sum(unaccounted) as unaccounted,
        sum(case when unaccounted > 0 then 1 else 0 end) as stretches_with_unaccounted_use,
        sum(case when unaccounted > 0 and cents_per_base_unit is null then 1 else 0 end) as unpriced_stretches,
        sum(case when unaccounted > 0 then coalesce(unaccounted * cents_per_base_unit, 0) else 0 end) as value_cents,
        min(case when unaccounted > 0 then coalesce(price_date, cast('9999-12-31' as date)) else cast('9999-12-31' as date) end)
            as oldest_price_date
    from priced
    group by household_id, food_id, unit_kind, base_unit, datefromparts(year(from_date), month(from_date), 1)
)

select
    m.household_id,
    m.food_id,
    f.food_name,
    m.usage_month,
    m.unit_kind,
    m.base_unit,
    cast(m.dropped as decimal(28, 4)) as stock_drop_quantity,
    cast(m.explained as decimal(28, 4)) as explained_by_cooking_quantity,
    cast(m.unaccounted as decimal(28, 4)) as unaccounted_quantity,
    m.stretches_with_unaccounted_use,
    case when m.unpriced_stretches > 0 then 'missing' else 'priced' end as price_status,
    cast(case when m.unpriced_stretches = 0 then m.value_cents end as decimal(28, 4)) as unaccounted_value_cents,
    cast(case when m.unpriced_stretches = 0 then m.value_cents / 100 end as decimal(28, 2)) as unaccounted_value,
    case when m.unpriced_stretches = 0 then m.oldest_price_date end as price_date
from monthly m
join {{ ref('stg_foods') }} f on f.food_id = m.food_id
where m.unaccounted > 0
