import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_LESSONS_ID, FAKE_PROJECT_DOCS_ID, startFakeNotion, type FakeNotion } from "./fake-notion.js";
import { createKbClient, KbError } from "./client.js";
import { createHttp } from "./http.js";
import { guardRequest } from "./guard.js";
import { LESSONS_DATA_SOURCE_ID, PROJECT_DOCS_DATA_SOURCE_ID } from "./config.js";

const TOKEN = "ntn_made-up-test-token-0000";
let notion: FakeNotion;
beforeEach(async () => {
  notion = await startFakeNotion(TOKEN);
});
afterEach(async () => {
  await notion.close();
});
const client = () => createKbClient({ token: TOKEN, baseUrl: notion.url });

const lesson = {
  title: "A made-up lesson",
  kind: "Learned",
  project: "Kitchen app",
  area: ["Agents", "Testing"],
  date: "2026-12-30",
  sourceCard: "https://trello.com/c/AAAAAAAA",
  reusable: true,
  status: "Draft",
  privateDataCheckDone: true,
  body: "First paragraph.\n\nSecond paragraph.",
};
const doc = {
  title: "A made-up project doc",
  project: "Kitchen app",
  type: "Explainer",
  area: ["API"],
  order: 3,
  filesDescribed: "apps/api/src/a.ts\napps/api/src/b.ts",
  verifiedAgainst: "abc1234",
  verifiedOn: "2026-12-30",
  reviewedBy: "Sonnet",
  explainedBack: "Not yet",
  adrs: "ADR-43",
  privateDataCheckDone: false,
};

describe("the config matches the fake Notion's databases", () => {
  it("uses the two Knowledge base data source ids", () => {
    expect(LESSONS_DATA_SOURCE_ID).toBe(FAKE_LESSONS_ID);
    expect(PROJECT_DOCS_DATA_SOURCE_ID).toBe(FAKE_PROJECT_DOCS_ID);
  });
});

describe("addLesson", () => {
  it("creates a row in Lessons with the real property names and types", async () => {
    const result = await client().addLesson(lesson);
    expect(result.action).toBe("created");
    expect(notion.pages).toHaveLength(1);
    const page = notion.pages[0]!;
    expect(page.dataSourceId).toBe(FAKE_LESSONS_ID);
    expect(Object.keys(page.properties).sort()).toEqual(
      ["Area", "Date", "Kind", "Private-data check done", "Project", "Reusable", "Source card", "Status", "Title"].sort(),
    );
    expect(page.properties["Private-data check done"]).toEqual({ checkbox: true });
    expect(page.properties.Reusable).toEqual({ checkbox: true });
    expect(page.properties.Date).toEqual({ date: { start: "2026-12-30" } });
    expect(page.children).toHaveLength(2);
  });

  it("sends the bearer token and a Notion version, and nothing else identifies the caller", async () => {
    await client().addLesson(lesson);
    const first = notion.requests[0]!;
    expect(first.authorization).toBe(`Bearer ${TOKEN}`);
    expect(first.notionVersion).toBe("2025-09-03");
  });

  it("refuses a row where the caller left out the private-data check, without calling Notion", async () => {
    const without: Record<string, unknown> = { ...lesson };
    delete without.privateDataCheckDone;
    await expect(client().addLesson(without)).rejects.toThrow(/privateDataCheckDone/);
    await expect(client().addLesson({ ...lesson, privateDataCheckDone: "yes" })).rejects.toThrow(/true or false/);
    expect(notion.requests).toHaveLength(0);
  });

  it("writes the box exactly as the caller set it, false included", async () => {
    await client().addLesson({ ...lesson, privateDataCheckDone: false });
    expect(notion.pages[0]!.properties["Private-data check done"]).toEqual({ checkbox: false });
  });

  it("refuses unknown fields (a database id, for one) and unknown options before calling Notion", async () => {
    await expect(client().addLesson({ ...lesson, database: FAKE_PROJECT_DOCS_ID })).rejects.toThrow(/Unknown field "database"/);
    await expect(client().addLesson({ ...lesson, kind: "Wrong" })).rejects.toThrow(/kind must be one of/);
    await expect(client().addLesson({ ...lesson, area: ["Nope"] })).rejects.toThrow(/area/);
    await expect(client().addLesson({ ...lesson, date: "30/12/2026" })).rejects.toThrow(/date/);
    await expect(client().addLesson({ ...lesson, sourceCard: "not a url" })).rejects.toThrow(/sourceCard/);
    await expect(client().addLesson({ ...lesson, title: "  " })).rejects.toThrow(/title/);
    expect(notion.requests).toHaveLength(0);
  });
});

describe("teaches", () => {
  it("accepts a Project docs row and refuses any other page id", async () => {
    const docRow = await client().upsertProjectDoc(doc);
    const ok = await client().addLesson({ ...lesson, teaches: [docRow.id] });
    expect(ok.action).toBe("created");
    expect(notion.pages.at(-1)!.properties.Teaches).toEqual({ relation: [{ id: docRow.id }] });
    const before = notion.pages.length;
    await expect(client().addLesson({ ...lesson, teaches: ["11111111-1111-1111-1111-111111111111"] })).rejects.toThrow(/not a row of Project docs/);
    expect(notion.pages).toHaveLength(before);
  });
});

describe("upsertProjectDoc", () => {
  it("creates a row in Project docs with the real property names and types", async () => {
    const result = await client().upsertProjectDoc(doc);
    expect(result.action).toBe("created");
    const page = notion.pages[0]!;
    expect(page.dataSourceId).toBe(FAKE_PROJECT_DOCS_ID);
    expect(Object.keys(page.properties).sort()).toEqual(
      ["ADRs", "Area", "Explained back", "Files described", "Order", "Private-data check done", "Project", "Reviewed by", "Title", "Type", "Verified against", "Verified on"].sort(),
    );
    expect(page.properties.Order).toEqual({ number: 3 });
    expect(page.properties["Private-data check done"]).toEqual({ checkbox: false });
  });

  it("updates the row with the same title instead of adding a second one", async () => {
    await client().upsertProjectDoc(doc);
    const result = await client().upsertProjectDoc({ ...doc, verifiedAgainst: "def5678", privateDataCheckDone: true });
    expect(result.action).toBe("updated");
    expect(notion.pages).toHaveLength(1);
    expect(notion.pages[0]!.properties["Verified against"]).toEqual({ rich_text: [{ text: { content: "def5678" } }] });
    expect(notion.pages[0]!.properties["Private-data check done"]).toEqual({ checkbox: true });
  });

  it("does not touch properties the caller left out when updating", async () => {
    await client().upsertProjectDoc(doc);
    await client().upsertProjectDoc({ title: doc.title, privateDataCheckDone: true });
    expect(notion.pages[0]!.properties.Type).toEqual({ select: { name: "Explainer" } });
  });

  it("refuses a body on update, because it would duplicate the page text", async () => {
    await client().upsertProjectDoc(doc);
    await expect(client().upsertProjectDoc({ ...doc, body: "More." })).rejects.toThrow(/body/);
  });
});

describe("the guard: only the two databases", () => {
  const seen = new Set<string>();
  it("lets through the calls the tool makes", () => {
    for (const ds of [LESSONS_DATA_SOURCE_ID, PROJECT_DOCS_DATA_SOURCE_ID]) {
      expect(() => guardRequest("POST", "/v1/pages", { parent: { type: "data_source_id", data_source_id: ds } }, seen)).not.toThrow();
      expect(() => guardRequest("POST", `/v1/data_sources/${ds}/query`, {}, seen)).not.toThrow();
    }
  });
  it("refuses any other database, page, search or user call", () => {
    const other = "11111111-1111-1111-1111-111111111111";
    expect(() => guardRequest("POST", "/v1/pages", { parent: { type: "data_source_id", data_source_id: other } }, seen)).toThrow(KbError);
    expect(() => guardRequest("POST", "/v1/pages", { parent: { type: "page_id", page_id: other } }, seen)).toThrow(KbError);
    expect(() => guardRequest("POST", "/v1/pages", { parent: { database_id: other } }, seen)).toThrow(KbError);
    expect(() => guardRequest("POST", `/v1/data_sources/${other}/query`, {}, seen)).toThrow(KbError);
    expect(() => guardRequest("GET", `/v1/pages/${other}`, undefined, seen)).toThrow(KbError);
    expect(() => guardRequest("PATCH", `/v1/pages/${other}`, {}, seen)).toThrow(KbError);
    expect(() => guardRequest("POST", "/v1/search", {}, seen)).toThrow(KbError);
    expect(() => guardRequest("PATCH", "/v1/pages/11111111-1111-1111-1111-111111111111?x=1", {}, new Set(["11111111-1111-1111-1111-111111111111"]))).toThrow(KbError);
    expect(() => guardRequest("GET", "/v1/users", undefined, seen)).toThrow(KbError);
    expect(() => guardRequest("GET", `/v1/blocks/${other}/children`, undefined, seen)).toThrow(KbError);
  });
});

describe("the token never appears in output", () => {
  const WRONG = "ntn_a-different-made-up-token";

  it("is not in an error message even when the server repeats the Authorization header", async () => {
    notion.echoTokenInErrors = true;
    const error = await createKbClient({ token: WRONG, baseUrl: notion.url })
      .addLesson(lesson)
      .then(
        () => undefined,
        (e: unknown) => e as Error,
      );
    expect(error).toBeInstanceOf(KbError);
    // The fake did echo it, so the redaction is what removed it.
    expect(notion.requests[0]!.authorization).toContain(WRONG);
    expect(error!.message).not.toContain(WRONG);
    expect(error!.message).toContain("[token hidden]");
    expect(error!.message).toMatch(/401/);
    expect(String(error!.stack)).not.toContain(WRONG);
  });

  it("is not in the error when Notion cannot be reached", async () => {
    const dead = await startFakeNotion(TOKEN);
    const url = dead.url;
    await dead.close();
    const error = await createKbClient({ token: TOKEN, baseUrl: url })
      .addLesson(lesson)
      .then(
        () => undefined,
        (e: unknown) => e as Error,
      );
    expect(error!.message).toMatch(/Could not reach Notion/);
    expect(error!.message).not.toContain(TOKEN);
  });

  it("is not in a successful result", async () => {
    const result = await client().addLesson(lesson);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});

describe("the wiring: guard, redirects and row parents are applied on the real call path", () => {
  const calls = () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen.push({ url, init });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    return { seen, fetchImpl };
  };

  it("sends nothing at all for a request the guard refuses", async () => {
    const { seen, fetchImpl } = calls();
    const http = createHttp({ token: TOKEN, baseUrl: "http://127.0.0.1:1", fetchImpl });
    const other = "11111111-1111-1111-1111-111111111111";
    await expect(http.send("POST", "/v1/search", {})).rejects.toThrow(/Refused/);
    await expect(http.send("GET", `/v1/pages/${other}`)).rejects.toThrow(/Refused/);
    await expect(http.send("POST", "/v1/pages", { parent: { type: "data_source_id", data_source_id: other }, properties: {} })).rejects.toThrow(/Refused/);
    await expect(http.send("PATCH", `/v1/pages/${other}`, { properties: {} })).rejects.toThrow(/Refused/);
    expect(seen).toHaveLength(0);
    http.allowPage(other);
    await http.send("PATCH", `/v1/pages/${other}`, { properties: {} });
    expect(seen).toHaveLength(1);
  });

  it("asks fetch to refuse redirects, and a redirect to another address is never followed", async () => {
    const { seen, fetchImpl } = calls();
    await createHttp({ token: TOKEN, baseUrl: "http://127.0.0.1:1", fetchImpl }).send("POST", `/v1/data_sources/${LESSONS_DATA_SOURCE_ID}/query`, {});
    expect(seen[0]!.init?.redirect).toBe("error");

    const elsewhere = await startFakeNotion(TOKEN);
    notion.redirectTo = elsewhere.url;
    await expect(client().addLesson(lesson)).rejects.toThrow(/Could not reach Notion/);
    await elsewhere.close();
    expect(elsewhere.requests).toHaveLength(0);
    expect(notion.pages).toHaveLength(0);
  });

  it("does not update a row that came back from a query but belongs to another database", async () => {
    const stray = "22222222-2222-2222-2222-222222222222";
    const sent: { method: string; path: string }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      sent.push({ method: init?.method ?? "GET", path });
      if (path.endsWith("/query")) {
        return new Response(JSON.stringify({ results: [{ id: stray, parent: { data_source_id: "33333333-3333-3333-3333-333333333333" } }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: "44444444-4444-4444-4444-444444444444", url: "https://example.test" }), { status: 200 });
    }) as unknown as typeof fetch;
    const result = await createKbClient({ token: TOKEN, baseUrl: "http://127.0.0.1:1", fetchImpl }).upsertProjectDoc(doc);
    expect(result.action).toBe("created");
    expect(sent.some((s) => s.path.includes(stray))).toBe(false);
    expect(sent.some((s) => s.method === "PATCH")).toBe(false);
  });
});
