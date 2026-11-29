-- store is the person's own spelling; the marts normalise it with seeds/store_aliases.csv.
select
    id as receipt_id,
    household_id,
    store,
    receipt_date,
    total_cents,
    {{ cents_to_dollars('total_cents') }} as total,
    created_at
from {{ source('app', 'receipt') }}
