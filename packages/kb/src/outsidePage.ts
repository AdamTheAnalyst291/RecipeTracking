import { LESSONS_DATA_SOURCE_ID, NOTION_BASE_URL, NOTION_VERSION, OUTSIDE_PAGE_ID } from "./config.js";
import { redact } from "./errors.js";

export interface CheckResult {
  ok: boolean;
  lines: string[];
}

// Deliberately separate from client.ts: this is the only code that touches a page outside the
// Knowledge base, and it does so only to prove Notion refuses. It prints status and error code only.
async function call(baseUrl: string, token: string, method: string, path: string, body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "notion-version": NOTION_VERSION, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as { code?: unknown };
  return { status: response.status, code: typeof json.code === "string" ? json.code : "" };
}

const REFUSALS = new Set(["object_not_found", "restricted_resource"]);

/**
 * Needs the real token; not run in CI. First a control (the connection can see Lessons, so a
 * failure below is not just a bad token), then a read and a no-change write on a page outside the
 * Knowledge base, which must both be refused.
 */
export async function runOutsidePageCheck(options: { token: string; baseUrl?: string; pageId?: string }): Promise<CheckResult> {
  const { token } = options;
  const baseUrl = options.baseUrl ?? NOTION_BASE_URL;
  const pageId = options.pageId ?? OUTSIDE_PAGE_ID;
  const lines: string[] = [];
  try {
    const control = await call(baseUrl, token, "GET", `/v1/data_sources/${LESSONS_DATA_SOURCE_ID}`);
    if (control.status !== 200) {
      lines.push(`Inconclusive: the control read of Lessons answered ${control.status} ${control.code}. The token was rejected or the connection cannot see Lessons, so the outside-page result would mean nothing.`);
      return { ok: false, lines: lines.map((l) => redact(l, token)) };
    }
    lines.push("Control: the connection can read Lessons (200).");
    let ok = true;
    for (const [label, method, body] of [
      ["Read of the outside page", "GET", undefined],
      ["No-change write to the outside page", "PATCH", { in_trash: false }],
    ] as const) {
      const r = await call(baseUrl, token, method, `/v1/pages/${pageId}`, body);
      const refused = (r.status === 404 || r.status === 403) && REFUSALS.has(r.code);
      ok &&= refused;
      lines.push(refused ? `${label}: refused as expected (${r.status} ${r.code}).` : `FAILED: ${label} answered ${r.status} ${r.code}. The connection reaches outside the Knowledge base: tell Adam, and remove the page from the connection's Content access.`);
    }
    lines.push(ok ? "PASS: the connection cannot read or write the outside page." : "FAIL: see above.");
    return { ok, lines: lines.map((l) => redact(l, token)) };
  } catch {
    return { ok: false, lines: ["Inconclusive: could not reach Notion."] };
  }
}
