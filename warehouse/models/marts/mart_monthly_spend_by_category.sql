-- Spend per spending category and month (card W2b), with the same definition as the app's
-- budgets (packages/db/src/budgets.ts, ADR-27): money out less refunds, by posted date, a split
-- counted in each part's category, uncategorized money and not-spending categories left out.
-- tests/assert_monthly_spend_matches_app_budgets.sql checks it against that query.
--
-- One row per category and month with any such money. The budget is the one in force that
-- month: the latest set on or before it, carried forward, with no rollover. A cleared budget
-- is empty.
with monthly as (
    select
        household_id,
        category_id,
        category_name,
        datefromparts(year(posted_on), month(posted_on), 1) as spend_month,
        sum(case when amount_cents < 0 then -amount_cents else 0 end) as money_out_cents,
        sum(case when amount_cents > 0 then amount_cents else 0 end) as refund_cents,
        -sum(amount_cents) as spent_cents,
        count(*) as part_count
    from {{ ref('int_money_spending_parts') }}
    group by household_id, category_id, category_name, datefromparts(year(posted_on), month(posted_on), 1)
)

select
    m.household_id,
    m.spend_month,
    m.category_id,
    m.category_name,
    cast(m.money_out_cents as bigint) as money_out_cents,
    cast(m.refund_cents as bigint) as refund_cents,
    cast(m.spent_cents as bigint) as spent_cents,
    {{ cents_to_dollars('m.spent_cents') }} as spent,
    m.part_count,
    b.amount_cents as budget_cents,
    {{ cents_to_dollars('b.amount_cents') }} as budget,
    case when b.amount_cents is not null then b.budget_month end as budget_from
from monthly m
outer apply (
    select top (1) x.amount_cents, x.budget_month
    from {{ ref('stg_money_budgets') }} x
    where x.household_id = m.household_id and x.category_id = m.category_id and x.budget_month <= m.spend_month
    order by x.budget_month desc
) as b
