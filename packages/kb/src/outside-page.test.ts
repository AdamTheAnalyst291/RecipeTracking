import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startFakeNotion, type FakeNotion } from "./fake-notion.js";
import { runOutsidePageCheck } from "./outside-page.js";
import { OUTSIDE_PAGE_ID } from "./config.js";

const TOKEN = "ntn_made-up-test-token-0000";
let notion: FakeNotion;
beforeEach(async () => {
  notion = await startFakeNotion(TOKEN);
});
afterEach(async () => {
  await notion.close();
});

describe("outside-page check", () => {
  it("passes when Notion says not found for both the read and the write", async () => {
    const r = await runOutsidePageCheck({ token: TOKEN, baseUrl: notion.url });
    expect(r.ok).toBe(true);
    expect(r.lines.join("\n")).toMatch(/object_not_found/);
    const outside = notion.requests.filter((q) => q.path.includes(OUTSIDE_PAGE_ID));
    expect(outside.map((q) => q.method).sort()).toEqual(["GET", "PATCH"]);
  });

  it("fails if the outside page can be read, which means the connection reaches too far", async () => {
    notion.pages.push({ id: OUTSIDE_PAGE_ID, dataSourceId: "x", properties: {}, children: [] });
    const r = await runOutsidePageCheck({ token: TOKEN, baseUrl: notion.url });
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toMatch(/FAILED/);
  });

  it("is inconclusive, not a pass, when the token itself is rejected", async () => {
    const r = await runOutsidePageCheck({ token: "ntn_wrong-made-up", baseUrl: notion.url });
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toMatch(/token was rejected|inconclusive/i);
  });

  it("never prints the token", async () => {
    notion.echoTokenInErrors = true;
    const r = await runOutsidePageCheck({ token: "ntn_wrong-made-up", baseUrl: notion.url });
    expect(r.lines.join("\n")).not.toContain("ntn_wrong-made-up");
    const ok = await runOutsidePageCheck({ token: TOKEN, baseUrl: notion.url });
    expect(ok.lines.join("\n")).not.toContain(TOKEN);
  });
});
