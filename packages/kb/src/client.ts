import { ALLOWED_DATA_SOURCES, LESSONS_DATA_SOURCE_ID, NOTION_BASE_URL, NOTION_VERSION, PROJECT_DOCS_DATA_SOURCE_ID } from "./config.js";
import { KbError, redact } from "./errors.js";
import { guardRequest } from "./guard.js";
import { buildRow, LESSON_FIELDS, PROJECT_DOC_FIELDS, titleOf } from "./payload.js";

export { KbError } from "./errors.js";

export interface RowResult {
  action: "created" | "updated";
  id: string;
  url: string;
}

export interface KbClient {
  /** Adds one row to Lessons. */
  addLesson(input: unknown): Promise<RowResult>;
  /** Adds a row to Project docs, or updates the one with the same Title. */
  upsertProjectDoc(input: unknown): Promise<RowResult>;
}

interface PageJson {
  id?: unknown;
  url?: unknown;
  parent?: { data_source_id?: unknown };
}

export function createKbClient(options: { token: string; baseUrl?: string }): KbClient {
  const { token } = options;
  const baseUrl = options.baseUrl ?? NOTION_BASE_URL;
  if (!token) throw new KbError("No token given.");
  const knownPages = new Set<string>();

  async function send(method: string, path: string, body?: unknown): Promise<unknown> {
    guardRequest(method, path, body, knownPages);
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        redirect: "error", // never forward the token to another address
        headers: { authorization: `Bearer ${token}`, "notion-version": NOTION_VERSION, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      const code = (e as { cause?: { code?: string } }).cause?.code;
      throw new KbError(`Could not reach Notion${code ? ` (${code})` : ""}.`);
    }
    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = undefined;
    }
    if (!response.ok) {
      const err = (json ?? {}) as { code?: unknown; message?: unknown };
      const detail = typeof err.message === "string" ? err.message : "";
      throw new KbError(redact(`Notion answered ${response.status}${typeof err.code === "string" ? ` ${err.code}` : ""}${detail ? `: ${detail}` : ""}`, token));
    }
    if (json === undefined) throw new KbError("Notion's answer was not JSON.");
    return json;
  }

  const toResult = (action: RowResult["action"], page: PageJson): RowResult => {
    if (typeof page.id !== "string") throw new KbError("Notion's answer had no page id.");
    return { action, id: page.id, url: typeof page.url === "string" ? page.url : "" };
  };

  const create = async (dataSource: string, row: { properties: unknown; children: unknown[] }) =>
    (await send("POST", "/v1/pages", {
      parent: { type: "data_source_id", data_source_id: dataSource },
      properties: row.properties,
      ...(row.children.length > 0 ? { children: row.children } : {}),
    })) as PageJson;

  // A relation id could point at any page the token can see, so each one must be a Project docs row.
  async function checkTeaches(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const norm = (id: string) => id.replaceAll("-", "").toLowerCase();
    const rows = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = (await send("POST", `/v1/data_sources/${PROJECT_DOCS_DATA_SOURCE_ID}/query`, { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) })) as {
        results?: PageJson[];
        has_more?: boolean;
        next_cursor?: string;
      };
      for (const r of page.results ?? []) if (typeof r.id === "string") rows.add(norm(r.id));
      cursor = page.has_more ? page.next_cursor : undefined;
    } while (cursor);
    const stray = ids.find((id) => !rows.has(norm(id)));
    if (stray) throw new KbError(`teaches: ${stray} is not a row of Project docs.`);
  }

  return {
    async addLesson(input) {
      const row = buildRow(LESSON_FIELDS, input, "create");
      await checkTeaches((input as { teaches?: string[] }).teaches ?? []);
      return toResult("created", await create(LESSONS_DATA_SOURCE_ID, row));
    },

    async upsertProjectDoc(input) {
      const title = titleOf(input);
      const found = (await send("POST", `/v1/data_sources/${PROJECT_DOCS_DATA_SOURCE_ID}/query`, {
        filter: { property: "Title", title: { equals: title } },
        page_size: 2,
      })) as { results?: PageJson[] };
      const matches = (found.results ?? []).filter((p) => typeof p.id === "string" && ALLOWED_DATA_SOURCES.includes(String(p.parent?.data_source_id)));
      if (matches.length > 1) throw new KbError(`More than one Project docs row is titled "${title}". Fix that in Notion first.`);
      const match = matches[0];
      if (!match) {
        const row = buildRow(PROJECT_DOC_FIELDS, input, "create");
        return toResult("created", await create(PROJECT_DOCS_DATA_SOURCE_ID, row));
      }
      const row = buildRow(PROJECT_DOC_FIELDS, input, "update");
      knownPages.add(String(match.id));
      return toResult("updated", (await send("PATCH", `/v1/pages/${String(match.id)}`, { properties: row.properties })) as PageJson);
    },
  };
}
