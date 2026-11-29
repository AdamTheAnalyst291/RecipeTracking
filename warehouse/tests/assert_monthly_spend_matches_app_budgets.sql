-- The mart's spend agrees with the app's own (card W2b). This is the spend part of monthQuery
-- in packages/db/src/budgets.ts, copied as it is and run for every month with a transaction,
-- on the app's tables rather than on the marts' working steps. If budgets.ts changes how it
-- counts spend, change this copy and the mart with it.
--
-- It fails for each category and month where the two differ, or that only one of them has.
-- The app also lists a spending category with nothing spent (Groceries, or one with a
-- budget) at 0; the mart has no row for it, so those rows are left out here.
with months as (
    select distinct household_id, datefromparts(year(posted_on), month(posted_on), 1) as m
    from {{ ref('stg_money_transactions') }}
),

-- monthQuery's parts, per month: a transaction's own category unless it is split, and each part
-- of a split in its part's category.
parts as (
    select mo.household_id, mo.m, t.category_id, t.amount_cents
    from months mo
    join {{ source('app', 'money_transaction') }} t
        on t.household_id = mo.household_id
        and t.category_id is not null
        and t.posted_on >= mo.m and t.posted_on < dateadd(month, 1, mo.m)
    where not exists (select 1 from {{ source('app', 'money_split') }} s where s.transaction_id = t.id)
    union all
    select mo.household_id, mo.m, s.category_id, s.amount_cents
    from months mo
    join {{ source('app', 'money_split') }} s on s.household_id = mo.household_id
    join {{ source('app', 'money_transaction') }} t on t.id = s.transaction_id and t.household_id = s.household_id
    where t.posted_on >= mo.m and t.posted_on < dateadd(month, 1, mo.m)
),

spent as (
    select household_id, m, category_id, -sum(amount_cents) as cents
    from parts
    group by household_id, m, category_id
),

app as (
    select c.household_id, s.m as spend_month, c.id as category_id, s.cents as spent_cents
    from {{ source('app', 'money_category') }} c
    join spent s on s.category_id = c.id and s.household_id = c.household_id
    where c.kind = 'spending'
),

mart as (
    select household_id, spend_month, category_id, spent_cents
    from {{ ref('mart_monthly_spend_by_category') }}
)

select 'in the app, not the mart' as problem, a.*
from (select * from app except select * from mart) as a
union all
select 'in the mart, not the app' as problem, m.*
from (select * from mart except select * from app) as m
