-- Every unit as a number of its kind's base unit: grams, millilitres or pieces. The app's
-- unit table already holds the factor between any two units of one kind. A clove, bunch and
-- the like are each a kind of their own with one unit, which is its own base, so none is ever
-- counted or priced as another.
with base_units as (
    select unit_id, unit_abbreviation, unit_kind
    from {{ ref('stg_units') }}
    where unit_abbreviation in ('g', 'ml', 'ea') or unit_kind not in ('mass', 'volume', 'count')
)

select
    u.unit_id,
    u.unit_abbreviation,
    u.unit_kind,
    b.unit_abbreviation as base_unit,
    cast(case when u.unit_id = b.unit_id then 1 else c.factor end as float) as base_factor
from {{ ref('stg_units') }} u
join base_units b on b.unit_kind = u.unit_kind
left join {{ ref('stg_unit_conversions') }} c
    on c.from_unit_id = u.unit_id and c.to_unit_id = b.unit_id
