import { LESSONS_DATA_SOURCE_ID, NOTION_BASE_URL, NOTION_VERSION, OUTSIDE_PAGE_IDS } from "./config.js";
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
    redirect: "error", // never forward the token to another address
    headers: { authorization: `Bearer ${token}`, "notion-version": NOTION_VERSION, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as { code?: unknown };
  return { status: response.status, code: typeof json.code === "string" ? json.code : "" };
}

type Answer = { status: number; code: string };
const describe = (r: Answer) => `${r.status}${r.code ? ` ${r.code}` : ""}`;
/** Only these two answers mean "Notion refused this connection". A bare 404 on a wrong id looks the same, which is why Adam confirms the pages exist. */
const refused = (r: Answer) => (r.status === 404 && r.code === "object_not_found") || (r.status === 403 && r.code === "restricted_resource");
const unavailable = (r: Answer) => r.status === 429 || r.status >= 500;

/**
 * Needs the real token; not run in CI, and it always talks to api.notion.com unless a test passes a
 * local address. First a control (the connection can see Lessons, so a failure below is not just a
 * bad token). Then, for each page outside the Knowledge base, a read that must be refused. Only if
 * the read is refused is a write tried (an empty property update, which changes nothing); a read
 * that succeeds is already a failure and no write is sent.
 */
export async function runOutsidePageCheck(options: { token: string; baseUrl?: string; pageIds?: readonly string[] }): Promise<CheckResult> {
  const { token } = options;
  const baseUrl = options.baseUrl ?? NOTION_BASE_URL;
  const pageIds = options.pageIds ?? OUTSIDE_PAGE_IDS;
  const lines: string[] = [];
  const done = (ok: boolean) => ({ ok, lines: lines.map((l) => redact(l, token)) });
  try {
    const control = await call(baseUrl, token, "GET", `/v1/data_sources/${LESSONS_DATA_SOURCE_ID}`);
    if (control.status !== 200) {
      lines.push(`INCONCLUSIVE: the control read of Lessons answered ${describe(control)}. The token was rejected, Notion is unavailable, or the connection cannot see Lessons, so the outside-page results would mean nothing.`);
      return done(false);
    }
    lines.push("Control: the connection can read Lessons (200).");
    let ok = true;
    let inconclusive = false;
    for (const id of pageIds) {
      const read = await call(baseUrl, token, "GET", `/v1/pages/${id}`);
      if (read.status === 200) {
        ok = false;
        lines.push(`FAILED: the connection can READ page ${id} (200). It reaches outside the Knowledge base: tell Adam and remove that page from the connection's Content access. No write was tried.`);
        continue;
      }
      if (unavailable(read) || !refused(read)) {
        inconclusive = true;
        ok = false;
        lines.push(`INCONCLUSIVE: reading page ${id} answered ${describe(read)}, which is not a refusal.`);
        continue;
      }
      const write = await call(baseUrl, token, "PATCH", `/v1/pages/${id}`, { properties: {} });
      if (refused(write)) {
        lines.push(`Page ${id}: read and write both refused as expected (${describe(read)}; ${describe(write)}).`);
      } else {
        ok = false;
        if (write.status === 200) lines.push(`FAILED: the connection can WRITE page ${id} (200). Tell Adam.`);
        else {
          inconclusive = true;
          lines.push(`INCONCLUSIVE: writing page ${id} answered ${describe(write)}, which is not a refusal.`);
        }
      }
    }
    if (ok) {
      lines.push(`PASS: Notion refused every outside page tried. This means something only if Adam has confirmed in Notion that each page id above still exists and is not under the Knowledge base: a deleted page also answers not-found.`);
    } else lines.push(inconclusive ? "NOT PASSED: at least one answer was inconclusive; run it again later." : "FAIL: see above.");
    return done(ok);
  } catch {
    lines.push("INCONCLUSIVE: could not reach Notion (or it redirected the request).");
    return done(false);
  }
}
