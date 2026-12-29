-- Card K12: a shopping list line says when pantry stock of its food was left out because it is
-- counted in a different kind of unit (12 oz of a spice against a line in tsp). The amount and
-- its unit are both set or both empty. Adds two nullable columns; nothing here drops or
-- rewrites anything, and it relies only on 0001 (unit) and 0007 (shopping_list_item).

ALTER TABLE shopping_list_item ADD
  uncounted_quantity DECIMAL(18, 4)   NULL CONSTRAINT ck_shopping_list_item_uncounted_quantity CHECK (uncounted_quantity > 0),
  uncounted_unit_id  UNIQUEIDENTIFIER NULL CONSTRAINT fk_shopping_list_item_uncounted_unit REFERENCES unit (id),
  CONSTRAINT ck_shopping_list_item_uncounted_whole CHECK (
    (uncounted_quantity IS NULL AND uncounted_unit_id IS NULL) OR (uncounted_quantity IS NOT NULL AND uncounted_unit_id IS NOT NULL));
