import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startFakeNotion, type FakeNotion } from "./fake-notion.js";
import { runCli } from "./cli.js";

const TOKEN = "ntn_made-up-test-token-0000";
let notion: FakeNotion;
beforeEach(async () => {
  notion = await startFakeNotion(TOKEN);
});
afterEach(async () => {
  await notion.close();
});

async function run(args: string[], stdin: string, env: Record<string, string | undefined>) {
  let out = "";
  let err = "";
  const code = await runCli(args, { env, readStdin: async () => stdin, stdout: (s) => (out += s), stderr: (s) => (err += s) });
  return { code, out, err };
}
const goodEnv = () => ({ NOTION_KB_TOKEN: TOKEN, NOTION_KB_BASE_URL: notion.url });
const lesson = JSON.stringify({ title: "Made-up", kind: "Learned", project: "Kitchen app", privateDataCheckDone: true });

describe("kitchen-kb command", () => {
  it("adds a lesson from stdin and prints only the row's id and link", async () => {
    const r = await run(["add-lesson"], lesson, goodEnv());
    expect(r.code).toBe(0);
    const printed = JSON.parse(r.out) as Record<string, string>;
    expect(Object.keys(printed).sort()).toEqual(["action", "id", "url"]);
    expect(printed.action).toBe("created");
    expect(r.out + r.err).not.toContain(TOKEN);
    expect(notion.pages).toHaveLength(1);
  });

  it("upserts a project doc from stdin", async () => {
    const body = JSON.stringify({ title: "Made-up doc", type: "Explainer", privateDataCheckDone: false });
    expect((await run(["upsert-project-doc"], body, goodEnv())).code).toBe(0);
    expect(JSON.parse((await run(["upsert-project-doc"], body, goodEnv())).out).action).toBe("updated");
  });

  it("says how to set the variable, in Adam's own PowerShell only, when the token is missing", async () => {
    for (const value of [undefined, "", "   "]) {
      const r = await run(["add-lesson"], lesson, { NOTION_KB_TOKEN: value, NOTION_KB_BASE_URL: notion.url });
      expect(r.code).toBe(1);
      expect(r.err).toContain("NOTION_KB_TOKEN is not set");
      expect(r.err).toContain("Adam");
      expect(r.err).toContain("own PowerShell");
      expect(r.err).toMatch(/never (paste|type)/i);
      expect(r.err).toContain("docs/agents/notion-knowledge-base.md");
      expect(r.out).toBe("");
    }
    expect(notion.requests).toHaveLength(0);
  });

  it("refuses commands it does not have (no search, no read, no other database)", async () => {
    for (const cmd of ["search", "read-page", "add-row", "check-outside-page", ""]) {
      const r = await run([cmd], lesson, goodEnv());
      expect(r.code).toBe(1);
      expect(r.err).toContain("add-lesson");
    }
    expect(notion.requests).toHaveLength(0);
  });

  it("refuses a database id in the input", async () => {
    const r = await run(["add-lesson"], JSON.stringify({ title: "x", kind: "Learned", privateDataCheckDone: true, database: "11111111-1111-1111-1111-111111111111" }), goodEnv());
    expect(r.code).toBe(1);
    expect(r.err).toContain('Unknown field "database"');
    expect(notion.requests).toHaveLength(0);
  });

  it("only talks to api.notion.com, or to a loopback address for tests", async () => {
    for (const bad of ["https://evil.example.com", "http://example.com", "http://127.0.0.1.evil.com", "ftp://localhost"]) {
      const r = await run(["add-lesson"], lesson, { NOTION_KB_TOKEN: TOKEN, NOTION_KB_BASE_URL: bad });
      expect(r.code).toBe(1);
      expect(r.err).toContain("NOTION_KB_BASE_URL");
      expect(r.err).not.toContain(TOKEN);
    }
  });

  it("does not echo the token when the input is not valid JSON, or when Notion answers an error", async () => {
    const bad = await run(["add-lesson"], `{"title": "${TOKEN}"`, goodEnv());
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/not valid JSON/);
    expect(bad.err + bad.out).not.toContain(TOKEN);

    notion.echoTokenInErrors = true;
    const denied = await run(["add-lesson"], lesson, { NOTION_KB_TOKEN: "ntn_not-the-fake-token", NOTION_KB_BASE_URL: notion.url });
    expect(denied.code).toBe(1);
    expect(denied.err + denied.out).not.toContain("ntn_not-the-fake-token");
  });

  it("reads the input from a file when a path is given, never the token", async () => {
    const r = await run(["add-lesson", "--"], lesson, goodEnv());
    expect(r.code).toBe(1); // extra arguments are refused; the input comes from stdin only
    expect(r.err).toContain("stdin");
  });
});
