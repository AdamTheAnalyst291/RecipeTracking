-- Recipe details and count units (card K10, ADR-25). Adds columns, one table and eight
-- units; no row is changed and nothing is dropped. The unit kind check is replaced by a
-- wider one, as 0009 did for import_source.

-- fridge_days and freezer_days: NULL is "unknown", 0 is "not recommended". yield_text is an
-- amount the recipe makes when that isn't servings ("2 cups", "9 lb").
ALTER TABLE recipe ADD
  description  NVARCHAR(4000) NULL,
  fridge_days  INT            NULL CONSTRAINT ck_recipe_fridge_days CHECK (fridge_days BETWEEN 0 AND 3650),
  freezer_days INT            NULL CONSTRAINT ck_recipe_freezer_days CHECK (freezer_days BETWEEN 0 AND 3650),
  yield_text   NVARCHAR(100)  NULL;

-- Notes on a recipe ("Make first", "Variant"), in the order written.
CREATE TABLE recipe_note (
  recipe_id UNIQUEIDENTIFIER NOT NULL CONSTRAINT fk_recipe_note_recipe REFERENCES recipe (id) ON DELETE CASCADE,
  position  INT              NOT NULL CONSTRAINT ck_recipe_note_position CHECK (position >= 1),
  title     NVARCHAR(200)    NULL,
  body      NVARCHAR(4000)   NOT NULL CONSTRAINT ck_recipe_note_body CHECK (LEN(body) > 0),
  CONSTRAINT pk_recipe_note PRIMARY KEY (recipe_id, position)
);

-- A clove isn't an "each", a bunch or a head, so each of these is a kind of its own. A kind
-- only converts within itself (unit_conversion's keys), and none has a conversion, so the
-- shopping list, pantry and "I made this" can never add or subtract two of them.
ALTER TABLE unit DROP CONSTRAINT ck_unit_kind;
ALTER TABLE unit ADD CONSTRAINT ck_unit_kind CHECK (kind IN
  ('mass', 'volume', 'count', 'clove', 'bunch', 'handful', 'stick', 'head', 'knob', 'rib', 'serving'));

INSERT unit (name, abbreviation, kind) VALUES
  ('clove', 'clove', 'clove'), ('bunch', 'bunch', 'bunch'), ('handful', 'handful', 'handful'),
  ('stick', 'stick', 'stick'), ('head', 'head', 'head'), ('knob', 'knob', 'knob'),
  ('rib', 'rib', 'rib'), ('serving', 'serving', 'serving');
