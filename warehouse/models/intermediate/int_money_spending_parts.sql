-- Every piece of money that counts as spend (card W2b), as packages/db/src/budgets.ts counts it:
-- a transaction in its own category, or each part of a split in its part's category (a split
-- transaction has no category of its own). Uncategorized money and not-spending categories
-- (transfers, pay, other income) are left out, so they are never spending or a refund.
-- Negative amounts are money out, positive ones refunds.
with parts as (
    select
        t.household_id,
        t.transaction_id,
        cast(null as uniqueidentifier) as split_id,
        t.posted_on,
        t.category_id,
        t.amount_cents
    from {{ ref('stg_money_transactions') }} t
    where t.category_id is not null
        and not exists (select 1 from {{ ref('stg_money_splits') }} s where s.transaction_id = t.transaction_id)

    union all

    select
        s.household_id,
        s.transaction_id,
        s.split_id,
        t.posted_on,
        s.category_id,
        s.amount_cents
    from {{ ref('stg_money_splits') }} s
    join {{ ref('stg_money_transactions') }} t
        on t.transaction_id = s.transaction_id and t.household_id = s.household_id
)

select
    p.household_id,
    p.transaction_id,
    p.split_id,
    p.posted_on,
    p.category_id,
    c.category_name,
    p.amount_cents
from parts p
join {{ ref('stg_money_categories') }} c
    on c.category_id = p.category_id and c.household_id = p.household_id
where c.category_kind = 'spending'
