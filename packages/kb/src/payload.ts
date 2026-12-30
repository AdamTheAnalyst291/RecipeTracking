import { AREAS, LESSON_OPTIONS, PROJECT_DOC_OPTIONS } from "./config.js";
import { KbError } from "./errors.js";

type Kind = "title" | "text" | "select" | "multi" | "date" | "url" | "checkbox" | "number" | "relation";
interface Field {
  /** The key the caller uses in the JSON. */
  key: string;
  /** The property's exact name in the Notion database. */
  notion: string;
  kind: Kind;
  options?: readonly string[];
  required?: boolean;
}

export const LESSON_FIELDS: readonly Field[] = [
  { key: "title", notion: "Title", kind: "title", required: true },
  { key: "area", notion: "Area", kind: "multi", options: AREAS },
  { key: "project", notion: "Project", kind: "select", options: LESSON_OPTIONS.project },
  { key: "kind", notion: "Kind", kind: "select", options: LESSON_OPTIONS.kind, required: true },
  { key: "date", notion: "Date", kind: "date" },
  { key: "sourceCard", notion: "Source card", kind: "url" },
  { key: "teaches", notion: "Teaches", kind: "relation" },
  { key: "reusable", notion: "Reusable", kind: "checkbox" },
  { key: "status", notion: "Status", kind: "select", options: LESSON_OPTIONS.status },
  { key: "privateDataCheckDone", notion: "Private-data check done", kind: "checkbox", required: true },
];

export const PROJECT_DOC_FIELDS: readonly Field[] = [
  { key: "title", notion: "Title", kind: "title", required: true },
  { key: "project", notion: "Project", kind: "select", options: PROJECT_DOC_OPTIONS.project },
  { key: "type", notion: "Type", kind: "select", options: PROJECT_DOC_OPTIONS.type },
  { key: "area", notion: "Area", kind: "multi", options: AREAS },
  { key: "order", notion: "Order", kind: "number" },
  { key: "filesDescribed", notion: "Files described", kind: "text" },
  { key: "verifiedAgainst", notion: "Verified against", kind: "text" },
  { key: "verifiedOn", notion: "Verified on", kind: "date" },
  { key: "reviewedBy", notion: "Reviewed by", kind: "select", options: PROJECT_DOC_OPTIONS.reviewedBy },
  { key: "explainedBack", notion: "Explained back", kind: "select", options: PROJECT_DOC_OPTIONS.explainedBack },
  { key: "adrs", notion: "ADRs", kind: "text" },
  { key: "privateDataCheckDone", notion: "Private-data check done", kind: "checkbox", required: true },
];

const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const CHUNK = 2000; // Notion's limit for one piece of rich text
const MAX_BLOCKS = 100;

const chunks = (text: string) => {
  const out: { text: { content: string } }[] = [];
  for (let i = 0; i < text.length; i += CHUNK) out.push({ text: { content: text.slice(i, i + CHUNK) } });
  return out.length > 0 ? out : [{ text: { content: "" } }];
};

function convert(field: Field, value: unknown): unknown {
  const bad = (what: string): never => {
    throw new KbError(`${field.key} ${what}`);
  };
  switch (field.kind) {
    case "title": {
      if (typeof value !== "string" || value.trim() === "") return bad("is required and must be some text");
      return { title: chunks(value.trim()) };
    }
    case "text":
      if (typeof value !== "string") return bad("must be text");
      return { rich_text: chunks(value) };
    case "select":
      if (typeof value !== "string" || !field.options?.includes(value)) return bad(`must be one of: ${field.options?.join(", ")}`);
      return { select: { name: value } };
    case "multi":
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && field.options?.includes(v))) {
        return bad(`must be a list made only of: ${field.options?.join(", ")}`);
      }
      return { multi_select: (value as string[]).map((name) => ({ name })) };
    case "date": {
      const ok = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
      if (!ok) return bad("must be a date like 2026-12-30");
      return { date: { start: value } };
    }
    case "url": {
      const ok = typeof value === "string" && URL.canParse(value) && new URL(value).protocol === "https:";
      if (!ok) return bad("must be an https link");
      return { url: value };
    }
    case "checkbox":
      if (typeof value !== "boolean") return bad("must be true or false, set by you");
      return { checkbox: value };
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return bad("must be a number");
      return { number: value };
    case "relation":
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && UUID.test(v))) return bad("must be a list of Notion page ids");
      return { relation: (value as string[]).map((id) => ({ id })) };
  }
}

export interface BuiltRow {
  properties: Record<string, unknown>;
  children: unknown[];
}

/**
 * Turns the caller's JSON into Notion properties. Unknown fields are refused (so a database id
 * cannot be smuggled in), every select value is checked against the database's real options, and
 * `privateDataCheckDone` must be given as true or false: there is no default.
 */
export function buildRow(fields: readonly Field[], input: unknown, mode: "create" | "update"): BuiltRow {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new KbError("The input must be one JSON object.");
  const record = input as Record<string, unknown>;
  const known = new Set(["body", ...fields.map((f) => f.key)]);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) throw new KbError(`Unknown field "${key}". Allowed fields: ${[...known].join(", ")}.`);
  }
  const properties: Record<string, unknown> = {};
  for (const field of fields) {
    const value = record[field.key];
    if (value === undefined) {
      if (field.required) {
        throw new KbError(
          field.key === "privateDataCheckDone"
            ? "privateDataCheckDone is required and must be true or false: run the private-data check yourself and say the result. There is no default."
            : `${field.key} is required.`,
        );
      }
      continue;
    }
    if (mode === "update" && field.key === "title") continue; // the title is how the row was found
    properties[field.notion] = convert(field, value);
  }
  const body = record.body;
  const children: unknown[] = [];
  if (body !== undefined) {
    if (typeof body !== "string") throw new KbError("body must be text.");
    if (mode === "update") throw new KbError("body can only be given when a row is created (it would be added a second time on update). Edit the page text in Notion.");
    const paragraphs = body.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p !== "");
    if (paragraphs.length > MAX_BLOCKS) throw new KbError(`body has more than ${MAX_BLOCKS} paragraphs.`);
    for (const p of paragraphs) children.push({ object: "block", type: "paragraph", paragraph: { rich_text: chunks(p) } });
  }
  return { properties, children };
}

export const titleOf = (input: unknown): string => {
  const title = (input as { title?: unknown } | null)?.title;
  if (typeof title !== "string" || title.trim() === "") throw new KbError("title is required and must be some text");
  return title.trim();
};
