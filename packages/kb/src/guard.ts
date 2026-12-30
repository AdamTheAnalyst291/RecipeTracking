import { ALLOWED_DATA_SOURCES } from "./config.js";
import { KbError } from "./errors.js";

const refuse = (what: string): never => {
  throw new KbError(`Refused: ${what}. This tool only adds rows to Lessons and Project docs in the Knowledge base (ADR-43).`);
};

/**
 * The one gate every Notion call passes through. It lets through exactly three kinds of call:
 * create a page whose parent is Lessons or Project docs; query Lessons or Project docs; and update
 * a page that one of those queries returned. Everything else (search, reading any other page,
 * users, blocks, any other database) is refused before a request is made.
 * `knownPages` holds the ids the queries returned; it is the only source of pages that may be updated.
 */
export function guardRequest(method: string, path: string, body: unknown, knownPages: ReadonlySet<string>): void {
  if (method === "POST" && path === "/v1/pages") {
    const parent = (body as { parent?: Record<string, unknown> } | undefined)?.parent ?? {};
    const keys = Object.keys(parent).filter((k) => k !== "type");
    const id = parent.data_source_id;
    if (keys.length !== 1 || keys[0] !== "data_source_id" || typeof id !== "string" || !ALLOWED_DATA_SOURCES.includes(id)) {
      refuse("a new page whose parent is not Lessons or Project docs");
    }
    return;
  }
  const query = /^\/v1\/data_sources\/([0-9a-f-]{36})\/query$/.exec(path);
  if (method === "POST" && query) {
    if (!ALLOWED_DATA_SOURCES.includes(query[1] ?? "")) refuse("a query of a database other than Lessons or Project docs");
    return;
  }
  const page = /^\/v1\/pages\/([0-9a-f-]{32,36})$/.exec(path);
  if (method === "PATCH" && page) {
    if (!knownPages.has(page[1] ?? "")) refuse("an update of a page that was not found in Lessons or Project docs");
    return;
  }
  refuse(`${method} ${path.split("?")[0]?.replace(/[0-9a-f-]{32,36}/gi, "<id>")}`);
}
