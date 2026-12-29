-- A typed measure is tagged a pilot seed only when the app says so (card K13, ADR-40). 0018 gave
-- food_measure.pilot_seed a default of 1, so a write that forgot the column was tagged anyway.
-- This drops that default; the app sets the column on every write (see FoodMeasuresOptions in
-- packages/db/src/foodMeasures.ts), and passing pilotSeed: false there ends the pilot tagging.
-- No row is changed. Relies on 0018 (food_measure).

ALTER TABLE food_measure DROP CONSTRAINT df_food_measure_pilot_seed;
