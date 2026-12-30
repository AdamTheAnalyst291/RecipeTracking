import { ALLOWED_DATA_SOURCES, LESSONS_DATA_SOURCE_ID, PROJECT_DOCS_DATA_SOURCE_ID } from "./config.js";
import { KbError } from "./errors.js";
import { createHttp } from "./http.js";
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

export function createKbClient(options: { token: string; baseUrl?: string; fetchImpl?: typeof fetch }): KbClient {
  const http = createHttp(options);
  const { send } = http;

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
      http.allowPage(String(match.id));
      return toResult("updated", (await send("PATCH", `/v1/pages/${String(match.id)}`, { properties: row.properties })) as PageJson);
    },
  };
}
