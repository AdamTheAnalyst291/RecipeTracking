-- One row per receipt line (card P4). price_cents is what was paid for the whole line, below
-- 0 for a discount; package_quantity is the size of one package, in unit_id.
select
    receipt_id,
    line_no as receipt_line_no,
    household_id,
    name as line_name,
    quantity as package_count,
    price_cents,
    {{ cents_to_dollars('price_cents') }} as price,
    package_quantity,
    unit_id,
    food_id,
    product_id
from {{ source('app', 'price_ledger') }}
