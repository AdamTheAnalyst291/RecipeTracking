select
    recipe_id,
    position,
    title as note_title,
    body as note_text
from {{ source('app', 'recipe_note') }}
