-- A food unit conversion joins two different kinds of unit, and a food has one per pair of
-- kinds, either way round (card W2a). Otherwise which one costs a recipe would be chance.
with rows_with_kinds as (
    select
        lower(s.food_name) as food_name,
        case when f.unit_kind < t.unit_kind then f.unit_kind else t.unit_kind end as first_kind,
        case when f.unit_kind < t.unit_kind then t.unit_kind else f.unit_kind end as second_kind
    from {{ ref('food_unit_conversions') }} s
    join {{ ref('stg_units') }} f on f.unit_abbreviation = s.from_unit collate database_default
    join {{ ref('stg_units') }} t on t.unit_abbreviation = s.to_unit collate database_default
)

select food_name, first_kind, second_kind, count(*) as n
from rows_with_kinds
group by food_name, first_kind, second_kind
having count(*) > 1 or first_kind = second_kind
