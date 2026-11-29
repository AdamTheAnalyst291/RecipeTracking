-- On any data (card W2a): a recipe has a cost per serving exactly when it isn't flagged
-- missing, and no total while an ingredient with an amount has no price.
select recipe_id, cost_status, total_cost_cents, cost_per_serving, price_date
from {{ ref('mart_recipe_cost') }}
where
    (cost_status = 'missing' and cost_per_serving is not null)
    or (cost_status <> 'missing' and (cost_per_serving is null or price_date is null))
    or (unpriced_ingredient_count > 0 and total_cost_cents is not null)
