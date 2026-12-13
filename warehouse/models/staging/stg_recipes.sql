select
    id as recipe_id,
    household_id,
    name as recipe_name,
    description,
    servings,
    yield_text,
    total_minutes,
    fridge_days,
    freezer_days,
    source_url,
    source_credit,
    created_at,
    updated_at
from {{ source('app', 'recipe') }}
