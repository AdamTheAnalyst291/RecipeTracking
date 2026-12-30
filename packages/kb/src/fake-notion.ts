// A local stand-in for the Notion API, for tests only. Its schemas are written out by hand from the
// real Lessons and Project docs databases (not imported from config.ts), so a typo in a property
// name, type or select option in the real payload code fails here the way it would fail in Notion.
import { createServer, type IncomingMessage, type Server } from "node:http";
import { randomUUID } from "node:crypto";

type PropertyType = "title" | "rich_text" | "select" | "multi_select" | "date" | "url" | "checkbox" | "number" | "relation";
type Schema = Record<string, { type: PropertyType; options?: string[] }>;

const AREA = ["Azure", "Auth", "Terraform", "CI", "API", "Database", "Web", "Agents", "Testing"];

export const FAKE_LESSONS_ID = "44563e74-b54e-8130-b2eb-000bbf83d78f";
export const FAKE_PROJECT_DOCS_ID = "44563e74-b54e-812c-b0ef-000bc7b09d09";

const SCHEMAS: Record<string, Schema> = {
  [FAKE_LESSONS_ID]: {
    Title: { type: "title" },
    Area: { type: "multi_select", options: AREA },
    Project: { type: "select", options: ["Kitchen app", "Any project"] },
    Kind: { type: "select", options: ["Learned", "Went wrong", "Do next time"] },
    Date: { type: "date" },
    "Source card": { type: "url" },
    Teaches: { type: "relation" },
    Reusable: { type: "checkbox" },
    Status: { type: "select", options: ["Draft", "Current", "Out of date"] },
    "Private-data check done": { type: "checkbox" },
  },
  [FAKE_PROJECT_DOCS_ID]: {
    Title: { type: "title" },
    Project: { type: "select", options: ["Kitchen app"] },
    Type: { type: "select", options: ["Architecture", "Walkthrough", "Explainer", "Glossary", "How to debug", "Checklist"] },
    Area: { type: "multi_select", options: AREA },
    Order: { type: "number" },
    "Files described": { type: "rich_text" },
    "Verified against": { type: "rich_text" },
    "Verified on": { type: "date" },
    "Reviewed by": { type: "select", options: ["Opus", "Sonnet", "Haiku", "Other model"] },
    "Explained back": { type: "select", options: ["Not yet", "Quizzed", "Passed"] },
    ADRs: { type: "rich_text" },
    "Private-data check done": { type: "checkbox" },
  },
};

export interface FakePage {
  id: string;
  dataSourceId: string;
  properties: Record<string, unknown>;
  children: unknown[];
}
export interface FakeRequest {
  method: string;
  path: string;
  body: unknown;
  authorization: string | undefined;
  notionVersion: string | undefined;
}
export interface FakeNotion {
  url: string;
  token: string;
  pages: FakePage[];
  requests: FakeRequest[];
  /** When set, every error body repeats the Authorization header, as a misbehaving server might. */
  echoTokenInErrors: boolean;
  /** When set, every request is answered with a 307 to this address. */
  redirectTo: string | undefined;
  /** When set, requests under /v1/pages answer this status (for example 429 or 500). */
  pagesStatus: number | undefined;
  close(): Promise<void>;
}

const text = (v: unknown): string => {
  const items = (v as { title?: unknown[]; rich_text?: unknown[] }).title ?? (v as { rich_text?: unknown[] }).rich_text ?? [];
  return (items as { text?: { content?: string } }[]).map((i) => i.text?.content ?? "").join("");
};

function validate(dataSourceId: string, properties: Record<string, unknown>): string | undefined {
  const schema = SCHEMAS[dataSourceId];
  if (!schema) return "unknown data source";
  for (const [name, raw] of Object.entries(properties)) {
    const def = schema[name];
    if (!def) return `${name} is not a property of this database`;
    const v = (raw ?? {}) as Record<string, unknown>;
    const body = v[def.type];
    if (body === undefined) return `${name} should be of type ${def.type}`;
    if (def.type === "select" && !def.options?.includes((body as { name?: string } | null)?.name ?? "")) return `${name}: unknown option`;
    if (def.type === "multi_select" && !(body as { name: string }[]).every((o) => def.options?.includes(o.name))) return `${name}: unknown option`;
    if (def.type === "checkbox" && typeof body !== "boolean") return `${name}: checkbox must be true or false`;
    if (def.type === "number" && typeof body !== "number") return `${name}: number expected`;
    if (def.type === "url" && typeof body !== "string") return `${name}: url expected`;
    if (def.type === "date" && typeof (body as { start?: unknown }).start !== "string") return `${name}: date.start expected`;
    if ((def.type === "title" || def.type === "rich_text") && !Array.isArray(body)) return `${name}: rich text array expected`;
  }
  return undefined;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : undefined;
}

export async function startFakeNotion(token: string): Promise<FakeNotion> {
  const state = { pages: [] as FakePage[], requests: [] as FakeRequest[], echoTokenInErrors: false, redirectTo: undefined as string | undefined, pagesStatus: undefined as number | undefined };
  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req).catch(() => undefined);
      const path = (req.url ?? "").split("?")[0] ?? "";
      state.requests.push({
        method: req.method ?? "",
        path,
        body,
        authorization: req.headers.authorization,
        notionVersion: req.headers["notion-version"] as string | undefined,
      });
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      const fail = (status: number, code: string, message: string) =>
        send(status, { object: "error", status, code, message: state.echoTokenInErrors ? `${message} (sent ${req.headers.authorization ?? ""})` : message });
      const pageJson = (p: FakePage) => ({
        object: "page",
        id: p.id,
        url: `https://www.notion.so/${p.id.replaceAll("-", "")}`,
        parent: { type: "data_source_id", data_source_id: p.dataSourceId },
        properties: p.properties,
      });

      if (state.redirectTo) {
        res.writeHead(307, { location: `${state.redirectTo}${path}` });
        return res.end();
      }
      if (state.pagesStatus && path.startsWith("/v1/pages/")) return fail(state.pagesStatus, "rate_limited_or_unavailable", "try later");
      if (req.headers.authorization !== `Bearer ${token}`) return fail(401, "unauthorized", "API token is invalid.");

      const method = req.method;
      if (method === "POST" && path === "/v1/pages") {
        const b = body as { parent?: { data_source_id?: string }; properties?: Record<string, unknown>; children?: unknown[] };
        const ds = b.parent?.data_source_id ?? "";
        if (!SCHEMAS[ds]) return fail(404, "object_not_found", "Could not find the database. Make sure it is shared with your integration.");
        const problem = validate(ds, b.properties ?? {});
        if (problem) return fail(400, "validation_error", problem);
        const page: FakePage = { id: randomUUID(), dataSourceId: ds, properties: b.properties ?? {}, children: b.children ?? [] };
        state.pages.push(page);
        return send(200, pageJson(page));
      }
      const query = /^\/v1\/data_sources\/([^/]+)\/query$/.exec(path);
      if (method === "POST" && query) {
        const ds = query[1] ?? "";
        if (!SCHEMAS[ds]) return fail(404, "object_not_found", "Could not find the data source.");
        const wanted = (body as { filter?: { title?: { equals?: string } } }).filter?.title?.equals;
        const results = state.pages.filter((p) => p.dataSourceId === ds && (wanted === undefined || text(p.properties.Title ?? {}) === wanted));
        return send(200, { object: "list", results: results.map(pageJson), has_more: false });
      }
      const pageMatch = /^\/v1\/pages\/([^/]+)$/.exec(path);
      if (pageMatch) {
        const page = state.pages.find((p) => p.id === pageMatch[1]);
        if (!page) return fail(404, "object_not_found", "Could not find page. Make sure the relevant pages and databases are shared with your integration.");
        if (method === "GET") return send(200, pageJson(page));
        if (method === "PATCH") {
          const props = (body as { properties?: Record<string, unknown> }).properties ?? {};
          const problem = validate(page.dataSourceId, props);
          if (problem) return fail(400, "validation_error", problem);
          page.properties = { ...page.properties, ...props };
          return send(200, pageJson(page));
        }
      }
      const dsMatch = /^\/v1\/data_sources\/([^/]+)$/.exec(path);
      if (method === "GET" && dsMatch && SCHEMAS[dsMatch[1] ?? ""]) return send(200, { object: "data_source", id: dsMatch[1] });
      return fail(404, "object_not_found", "Not found");
    })();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}`,
    token,
    pages: state.pages,
    requests: state.requests,
    get echoTokenInErrors() {
      return state.echoTokenInErrors;
    },
    set echoTokenInErrors(v: boolean) {
      state.echoTokenInErrors = v;
    },
    get redirectTo() {
      return state.redirectTo;
    },
    set redirectTo(v: string | undefined) {
      state.redirectTo = v;
    },
    get pagesStatus() {
      return state.pagesStatus;
    },
    set pagesStatus(v: number | undefined) {
      state.pagesStatus = v;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
