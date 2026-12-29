-- Measures that join weight, volume and count for one food (card K13, ADR-40). Adds four tables
-- and four nullable columns on shopping_list_item; no row is changed and nothing is dropped. Relies on 0001 (food,
-- household, unit) and 0007 (shopping_list_item).

-- Reference foods: public measurements every household shares, loaded by an import script
-- (USDA FoodData Central, Foundation and SR Legacy). Never changed by a household.
CREATE TABLE reference_food (
  id             UNIQUEIDENTIFIER NOT NULL CONSTRAINT pk_reference_food PRIMARY KEY CONSTRAINT df_reference_food_id DEFAULT NEWSEQUENTIALID(),
  source         VARCHAR(20)      NOT NULL CONSTRAINT ck_reference_food_source CHECK (source IN ('usda-foundation', 'usda-sr-legacy')),
  source_food_id INT              NOT NULL,
  name           NVARCHAR(300)    NOT NULL,
  imported_at    DATETIME2(0)     NOT NULL CONSTRAINT df_reference_food_imported DEFAULT SYSUTCDATETIME(),
  CONSTRAINT uq_reference_food_source UNIQUE (source, source_food_id)
);
CREATE INDEX ix_reference_food_name ON reference_food (name);

-- One measure of a reference food: grams per millilitre (a volume measure such as "1 cup"),
-- or grams per each (a named size such as "1 medium"). Only the first is trusted; the second
-- is an estimate. data_points and std_dev are kept when the source has them.
CREATE TABLE reference_measure (
  id                UNIQUEIDENTIFIER NOT NULL CONSTRAINT pk_reference_measure PRIMARY KEY CONSTRAINT df_reference_measure_id DEFAULT NEWSEQUENTIALID(),
  reference_food_id UNIQUEIDENTIFIER NOT NULL CONSTRAINT fk_reference_measure_food REFERENCES reference_food (id) ON DELETE CASCADE,
  description       NVARCHAR(200)    NOT NULL,
  grams_per_ml      DECIMAL(12, 6)   NULL CONSTRAINT ck_reference_measure_ml CHECK (grams_per_ml > 0),
  grams_per_each    DECIMAL(12, 4)   NULL CONSTRAINT ck_reference_measure_each CHECK (grams_per_each > 0),
  data_points       INT              NULL,
  std_dev           DECIMAL(12, 4)   NULL,
  CONSTRAINT ck_reference_measure_one CHECK ((grams_per_ml IS NULL AND grams_per_each IS NOT NULL) OR (grams_per_ml IS NOT NULL AND grams_per_each IS NULL))
);
CREATE INDEX ix_reference_measure_food ON reference_measure (reference_food_id);

-- The household's confirmed link from a food to a reference food, and which volume and which size
-- measure it chose where there are several (a cup of flour spooned or sifted). Never made by name alone.
CREATE TABLE food_reference_link (
  food_id           UNIQUEIDENTIFIER NOT NULL CONSTRAINT pk_food_reference_link PRIMARY KEY CONSTRAINT fk_food_reference_link_food REFERENCES food (id) ON DELETE CASCADE,
  household_id      UNIQUEIDENTIFIER NOT NULL CONSTRAINT fk_food_reference_link_household REFERENCES household (id),
  reference_food_id UNIQUEIDENTIFIER NOT NULL CONSTRAINT fk_food_reference_link_reference REFERENCES reference_food (id),
  chosen_density_id UNIQUEIDENTIFIER NULL CONSTRAINT fk_food_reference_link_density REFERENCES reference_measure (id),
  chosen_each_id    UNIQUEIDENTIFIER NULL CONSTRAINT fk_food_reference_link_each REFERENCES reference_measure (id),
  how               VARCHAR(10)      NOT NULL CONSTRAINT df_food_reference_link_how DEFAULT 'confirmed' CONSTRAINT ck_food_reference_link_how CHECK (how IN ('confirmed')),
  confirmed_at      DATETIME2(0)     NOT NULL CONSTRAINT df_food_reference_link_confirmed DEFAULT SYSUTCDATETIME()
);

-- What the household measured or typed for a food. Append-only: a new value supersedes the old
-- one, and the old row stays as history. A typed density is compared with the reference value
-- when the food is linked, and the difference is kept as measured error.
CREATE TABLE food_measure (
  id              UNIQUEIDENTIFIER NOT NULL CONSTRAINT pk_food_measure PRIMARY KEY CONSTRAINT df_food_measure_id DEFAULT NEWSEQUENTIALID(),
  household_id    UNIQUEIDENTIFIER NOT NULL CONSTRAINT fk_food_measure_household REFERENCES household (id),
  food_id         UNIQUEIDENTIFIER NOT NULL CONSTRAINT fk_food_measure_food REFERENCES food (id) ON DELETE CASCADE,
  kind            VARCHAR(10)      NOT NULL CONSTRAINT ck_food_measure_kind CHECK (kind IN ('density', 'each')),
  value           DECIMAL(12, 6)   NOT NULL CONSTRAINT ck_food_measure_value CHECK (value > 0),
  tier            VARCHAR(10)      NOT NULL CONSTRAINT ck_food_measure_tier CHECK (tier IN ('measured', 'estimate')),
  typed_text      NVARCHAR(100)    NOT NULL,
  -- how it was made: typed by the household. pilot_seed marks values entered while the app is
  -- being seeded by hand, so they can be told apart from later ones and checked against the reference. The app sets
  -- it on every write (see FoodMeasuresOptions); there is no default to leave it tagged by accident.
  how             VARCHAR(10)      NOT NULL CONSTRAINT ck_food_measure_how CHECK (how IN ('typed')),
  pilot_seed      BIT              NOT NULL,
  reference_value DECIMAL(12, 6)   NULL,
  error_percent   DECIMAL(9, 2)    NULL,
  recorded_at     DATETIME2(0)     NOT NULL CONSTRAINT df_food_measure_recorded DEFAULT SYSUTCDATETIME(),
  superseded_at   DATETIME2(0)     NULL
);
CREATE UNIQUE INDEX uq_food_measure_current ON food_measure (food_id, kind) WHERE superseded_at IS NULL;

-- A shopping line that left stock out of its sum, or counted it by an estimate, says so.
ALTER TABLE shopping_list_item ADD
  uncounted_quantity DECIMAL(18, 4)   NULL,
  uncounted_unit_id  UNIQUEIDENTIFIER NULL CONSTRAINT fk_shopping_list_item_uncounted_unit REFERENCES unit (id),
  estimated_quantity DECIMAL(18, 4)   NULL,
  estimated_unit_id  UNIQUEIDENTIFIER NULL CONSTRAINT fk_shopping_list_item_estimated_unit REFERENCES unit (id);
