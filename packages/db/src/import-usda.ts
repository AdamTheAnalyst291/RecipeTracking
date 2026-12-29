#!/usr/bin/env node
// One-time load of USDA household measures into the kitchen database (card K13, ADR-40).
// Download the Foundation Foods or SR Legacy CSV zip from https://fdc.nal.usda.gov/download-datasets/ ,
// unzip it, then run from the repo root:
//   pnpm --filter @kitchen/db import:usda -- <folder with food.csv> usda-sr-legacy [--min-data-points N] [--write]
// Without --write it only reads the files and prints what it would load, and never connects to a
// database, whatever SQL_SERVER and SQL_DATABASE say. With --write it loads in batches of 500 foods
// inside one transaction and prints a line after each batch (nothing is saved until the last one). Reads three files from the folder:
// food.csv, food_portion.csv and measure_unit.csv.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sqlTarget } from "./connect.js";
import { importUsdaMeasures, type UsdaSource } from "./usdaImport.js";
import { parseCsv, readUsdaMeasures } from "./usdaMeasures.js";

const isUsdaSource = (value: string | undefined): value is UsdaSource => value === "usda-foundation" || value === "usda-sr-legacy";

const args = process.argv.slice(2).filter((a) => a !== "--");
const write = args.includes("--write");
const cutoffAt = args.indexOf("--min-data-points");
const minDataPoints = cutoffAt >= 0 ? Number(args[cutoffAt + 1]) : undefined;
const positional = args.filter((a, i) => !a.startsWith("--") && !(cutoffAt >= 0 && i === cutoffAt + 1));
const unknownFlags = args.filter((a) => a.startsWith("--") && a !== "--write" && a !== "--min-data-points");
const [folder, source] = positional;
if (!folder || !isUsdaSource(source) || unknownFlags.length > 0 || positional.length > 2 || (minDataPoints !== undefined && !Number.isFinite(minDataPoints))) {
  console.error(
    `${unknownFlags.length > 0 ? `Unknown option ${unknownFlags.join(", ")}. ` : ""}Usage: import:usda -- <folder with food.csv, food_portion.csv, measure_unit.csv> <usda-foundation|usda-sr-legacy> [--min-data-points N] [--write]`,
  );
  process.exit(1);
}

const read = async (name: string) => parseCsv(await readFile(join(folder, name), "utf8"));
const report = readUsdaMeasures(await read("food.csv"), await read("food_portion.csv"), await read("measure_unit.csv"), minDataPoints === undefined ? {} : { minDataPoints });
const p = report.portions;
console.log(`Read ${p.read} portions: kept ${p.volume} volume and ${p.size} size measures for ${report.foods.length} foods; dropped ${p.otherUnit} in other units, ${p.weak} weak, ${p.invalid} unusable.`);
if (!write) {
  console.log("Nothing was written. Add --write to load these into the database.");
  process.exit(0);
}

const target = sqlTarget(process.env);
if (!target) {
  console.error("Set SQL_SERVER and SQL_DATABASE (or SQL_CONNECTION_STRING for a trial run). See \"Loading USDA measures\" in the README.");
  process.exit(1);
}
console.log(`Connecting to ${target.label}...`);
const pool = await target.connect();
try {
  const result = await importUsdaMeasures(pool, source, report.foods, {
    onProgress: (loaded, total) => console.log(`Loaded ${loaded} of ${total} foods...`),
  });
  console.log(`Loaded ${result.foods} reference foods and ${result.measures} measures.`);
} finally {
  await pool.close();
}
