{{ config(enabled=target.name == 'fixture') }}
-- Monthly spend by category for the fixture money, worked out by hand (card W2b). Fails for
-- each row the mart gets wrong, leaves out or adds. Only the fixture target has these rows.
--
-- Left out entirely: the transfer out (11-23) and in (12-02) and the Transfers part of the
-- 11-30 split (not spending), the payroll (11-25) and the 11-26 purchase (uncategorized).
--   Groceries, October: 10-31 -2000. Spent 2000. No budget yet (it starts in November).
--   Groceries, November: 11-22 -4512, the 11-24 split's -3500, the 11-27 refund +1200 and
--     the 11-30 split's -4000. Out 12012, refunds 1200, spent 10812, 4 parts. Budget 60000,
--     set from November.
--   Household, November: the 11-24 split's -2500. Spent 2500. Its budget was cleared.
--   Groceries, December: 12-01 -8000. Spent 8000. Budget 50000, set from December.
--   Household, December: the 12-03 refund +3000. Out 0, refunds 3000, spent -3000.
with expected as (
    select
        cast(category_id as uniqueidentifier) as category_id,
        category_name,
        cast(spend_month as date) as spend_month,
        cast(money_out_cents as bigint) as money_out_cents,
        cast(refund_cents as bigint) as refund_cents,
        cast(spent_cents as bigint) as spent_cents,
        cast(spent as decimal(19, 2)) as spent,
        part_count,
        cast(budget_cents as bigint) as budget_cents,
        cast(budget as decimal(19, 2)) as budget,
        cast(budget_from as date) as budget_from
    from (values
        ('00000000-0000-0000-0000-000000000201', N'Groceries', '2026-10-01', 2000, 0, 2000, 20.00, 1, null, null, null),
        ('00000000-0000-0000-0000-000000000201', N'Groceries', '2026-11-01', 12012, 1200, 10812, 108.12, 4, 60000, 600.00, '2026-11-01'),
        ('00000000-0000-0000-0000-000000000202', N'Household', '2026-11-01', 2500, 0, 2500, 25.00, 1, null, null, null),
        ('00000000-0000-0000-0000-000000000201', N'Groceries', '2026-12-01', 8000, 0, 8000, 80.00, 1, 50000, 500.00, '2026-12-01'),
        ('00000000-0000-0000-0000-000000000202', N'Household', '2026-12-01', 0, 3000, -3000, -30.00, 1, null, null, null)
    ) as v (
        category_id, category_name, spend_month, money_out_cents, refund_cents, spent_cents, spent,
        part_count, budget_cents, budget, budget_from
    )
),

actual as (
    select
        category_id, category_name, spend_month, money_out_cents, refund_cents, spent_cents, spent,
        part_count, budget_cents, budget, budget_from
    from {{ ref('mart_monthly_spend_by_category') }}
)

-- except treats two empty values as equal, which a comparison with = would not.
select 'expected, not in the mart' as problem, e.*
from (select * from expected except select * from actual) as e
union all
select 'in the mart, not expected' as problem, a.*
from (select * from actual except select * from expected) as a
