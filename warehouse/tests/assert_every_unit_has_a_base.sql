-- On any data (card K10): a unit missing here would have its recipe lines counted as "each",
-- and priced as one.
select u.unit_id, u.unit_abbreviation, u.unit_kind
from {{ ref('stg_units') }} u
left join {{ ref('int_unit_to_base') }} b on b.unit_id = u.unit_id
where b.base_factor is null
