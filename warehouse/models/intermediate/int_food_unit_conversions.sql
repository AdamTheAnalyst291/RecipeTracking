-- A food's conversions between kinds of unit (a cup of flour in grams), from
-- seeds/food_unit_conversions.csv, in base units and in both directions: one base unit of
-- from_kind is base_factor base units of to_kind. These are typical values, so anything
-- costed with one is flagged as estimated. Foods are matched on their exact name, ignoring
-- case; food.name has its own collation, hence the collate.
with conversions as (
    select
        f.household_id,
        f.food_id,
        from_unit.unit_kind as from_kind,
        to_unit.unit_kind as to_kind,
        cast(s.factor as float) * to_unit.base_factor / from_unit.base_factor as base_factor
    from {{ ref('food_unit_conversions') }} s
    join {{ ref('stg_foods') }} f
        on f.food_name = s.food_name collate Latin1_General_100_CI_AS
    join {{ ref('int_unit_to_base') }} from_unit
        on from_unit.unit_abbreviation = s.from_unit collate database_default
    join {{ ref('int_unit_to_base') }} to_unit
        on to_unit.unit_abbreviation = s.to_unit collate database_default
)

select household_id, food_id, from_kind, to_kind, base_factor
from conversions
union all
select household_id, food_id, to_kind as from_kind, from_kind as to_kind, 1 / base_factor as base_factor
from conversions
