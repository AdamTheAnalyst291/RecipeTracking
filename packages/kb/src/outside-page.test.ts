import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startFakeNotion, type FakeNotion } from "./fake-notion.js";
import { runOutsidePageCheck } from "./outside-page.js";
import { NOTION_BASE_URL, OUTSIDE_PAGE_IDS } from "./config.js";

const TOKEN = "ntn_made-up-test-token-0000";
let notion: FakeNotion;
beforeEach(async () => {
  notion = await startFakeNotion(TOKEN);
});
afterEach(async () => {
  await notion.close();
});
const text = (r: { lines: string[] }) => r.lines.join("\n");

describe("outside-page check", () => {
  it("passes when Notion refuses the read and the write of every outside page, and says Adam must confirm the pages exist", async () => {
    const r = await runOutsidePageCheck({ token: TOKEN, baseUrl: notion.url });
    expect(r.ok).toBe(true);
    expect(text(r)).toMatch(/object_not_found/);
    expect(text(r)).toMatch(/Adam has confirmed in Notion/);
    expect(OUTSIDE_PAGE_IDS.length).toBeGreaterThan(1);
    for (const id of OUTSIDE_PAGE_IDS) {
      expect(notion.requests.filter((q) => q.path === `/v1/pages/${id}`).map((q) => q.method)).toEqual(["GET", "PATCH"]);
    }
    // The write changes nothing: no trash flag, no property.
    const writes = notion.requests.filter((q) => q.method === "PATCH");
    for (const w of writes) expect(w.body).toEqual({ properties: {} });
  });

  it("fails, and sends no write, if an outside page can be read", async () => {
    const leaked = OUTSIDE_PAGE_IDS[0]!;
    notion.pages.push({ id: leaked, dataSourceId: "x", properties: {}, children: [] });
    const r = await runOutsidePageCheck({ token: TOKEN, baseUrl: notion.url });
    expect(r.ok).toBe(false);
    expect(text(r)).toMatch(/FAILED: the connection can READ page/);
    expect(notion.requests.some((q) => q.method === "PATCH" && q.path === `/v1/pages/${leaked}`)).toBe(false);
  });

  it("does not pass when the answer is rate-limiting or a server error, only a real refusal counts", async () => {
    for (const status of [429, 500, 503]) {
      notion.pagesStatus = status;
      const r = await runOutsidePageCheck({ token: TOKEN, baseUrl: notion.url });
      expect(r.ok).toBe(false);
      expect(text(r)).toMatch(/INCONCLUSIVE/);
      expect(text(r)).not.toMatch(/^PASS:/m);
    }
  });

  it("is inconclusive, not a pass, when the token itself is rejected", async () => {
    const r = await runOutsidePageCheck({ token: "ntn_wrong-made-up", baseUrl: notion.url });
    expect(r.ok).toBe(false);
    expect(text(r)).toMatch(/INCONCLUSIVE/);
  });

  it("refuses to follow a redirect, so the token cannot be sent elsewhere", async () => {
    const other = await startFakeNotion(TOKEN);
    notion.redirectTo = other.url;
    const r = await runOutsidePageCheck({ token: TOKEN, baseUrl: notion.url });
    await other.close();
    expect(r.ok).toBe(false);
    expect(other.requests).toHaveLength(0);
  });

  it("talks to api.notion.com by default", () => {
    expect(NOTION_BASE_URL).toBe("https://api.notion.com");
  });

  it("never prints the token", async () => {
    notion.echoTokenInErrors = true;
    const r = await runOutsidePageCheck({ token: "ntn_wrong-made-up", baseUrl: notion.url });
    expect(text(r)).not.toContain("ntn_wrong-made-up");
    expect(text(await runOutsidePageCheck({ token: TOKEN, baseUrl: notion.url }))).not.toContain(TOKEN);
  });
});
