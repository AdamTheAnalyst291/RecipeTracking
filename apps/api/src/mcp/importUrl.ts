/**
 * What save_recipe may fetch when Claude gives it a url (card SEC4, ADR-26). Claude can read
 * the household's money, and text it reads (a recipe page, a receipt, a bank description) could
 * ask it to "import" an address carrying that data to someone else's server. So an address from
 * Claude may hold only what a recipe page's address needs, and nothing that could carry data:
 *
 * - only http or https, on the usual port, with no username or password;
 * - the query and fragment are dropped: the page fetched is the origin and path alone. One
 *   longer than a tracking tag needs is refused outright, as a sign something is wrong;
 * - the host and path may use only letters, digits and `-_.~/` (checked after percent-decoding);
 * - a short host (at most five labels) and path;
 * - no run of letters and digits mixed together, or of letters alone, long enough to be encoded
 *   data (base64, hex, a run-together word list), and few of the short mixed runs or case
 *   changes that base64 cut into pieces would show;
 * - at most four separate numbers and eight digits, which real recipe ids and dated paths fit,
 *   and at most one number in the host name.
 *
 * Words can still get through (a payee's name as a slug), so the connector's "ask before write
 * tools" stays the main control; this caps what one approved call could carry. The web app's
 * paste box (`POST /recipe-import`) doesn't use these rules: only the person types there.
 */
export type McpImportUrl = { ok: true; url: string } | { ok: false; message: string };

export const MCP_URL_LIMITS = {
  /** The query and fragment together, though neither is sent: room for tracking tags. */
  query: 100,
  hostLength: 80,
  hostLabels: 5,
  pathLength: 160,
  /** A run of letters with no digit or separator, like a run-together slug. */
  letterRun: 32,
  /** A run that mixes letters and digits, like a hex or base64 token. */
  mixedRun: 10,
  /** How many runs may mix letters and digits at all, like food52 or a19636089. */
  mixedRuns: 2,
  /** Lowercase then uppercase inside a run, like ChickenSoup; base64 does it all the time. */
  caseBumps: 2,
  numbers: 4,
  /** Like food52.com; an address by IP has four. */
  hostNumbers: 1,
  digits: 8,
} as const;

const SAFE = /^[\p{L}\p{M}\p{N}\-_.~/]*$/u;

const refused = (why: string): McpImportUrl => ({
  ok: false,
  message: `That address can't be imported through Claude: ${why}. Paste it into the app's recipe import instead, or give the recipe's text.`,
});

export function mcpImportUrl(text: string): McpImportUrl {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return refused("it isn't a web address");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return refused("it isn't an http or https address");
  if (url.username || url.password) return refused("it has a username or password in it");
  if (url.port !== "") return refused("it names a port");
  // Never sent; a long one isn't a tracking tag but something to carry.
  if (url.search.length + url.hash.length > MCP_URL_LIMITS.query) return refused("its query is too long");

  const host = url.hostname;
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return refused("its path isn't readable");
  }
  if (host.length > MCP_URL_LIMITS.hostLength || host.split(".").length > MCP_URL_LIMITS.hostLabels) return refused("its host name is too long");
  if (path.length > MCP_URL_LIMITS.pathLength) return refused("its path is too long");
  if (!SAFE.test(host) || !SAFE.test(path)) return refused("it has characters a recipe page's address doesn't need");

  const runs = `${host}/${path}`.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  let mixed = 0;
  let caseBumps = 0;
  for (const run of runs) {
    const letters = /\p{L}/u.test(run);
    const digits = /\p{N}/u.test(run);
    if (letters && digits) mixed++;
    caseBumps += (run.match(/\p{Ll}\p{Lu}/gu) ?? []).length;
    if (letters && digits && run.length >= MCP_URL_LIMITS.mixedRun) return refused("part of it looks like encoded data");
    if (letters && !digits && run.length > MCP_URL_LIMITS.letterRun) return refused("part of it looks like encoded data");
  }
  // Base64 cut into short pieces: each piece passes, but together they mix case and digits throughout.
  if (mixed > MCP_URL_LIMITS.mixedRuns || caseBumps > MCP_URL_LIMITS.caseBumps) return refused("part of it looks like encoded data");
  const numbers = `${host}/${path}`.match(/\p{N}+/gu) ?? [];
  if ((host.match(/\p{N}+/gu) ?? []).length > MCP_URL_LIMITS.hostNumbers) return refused("its host name has more numbers in it than a website's name needs");
  if (numbers.length > MCP_URL_LIMITS.numbers || numbers.join("").length > MCP_URL_LIMITS.digits) return refused("it has more numbers in it than a recipe page's address needs");

  return { ok: true, url: `${url.origin}${url.pathname}` };
}
