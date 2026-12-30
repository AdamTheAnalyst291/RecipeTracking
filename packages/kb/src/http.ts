import { NOTION_BASE_URL, NOTION_VERSION } from "./config.js";
import { KbError, redact } from "./errors.js";
import { guardRequest } from "./guard.js";

export interface Http {
  /** Every Notion call this package makes goes through here, and through the guard first. */
  send(method: string, path: string, body?: unknown): Promise<unknown>;
  /** Pages a query returned: the only pages `send` will update. */
  allowPage(id: string): void;
}

export function createHttp(options: { token: string; baseUrl?: string; fetchImpl?: typeof fetch }): Http {
  const { token } = options;
  const baseUrl = options.baseUrl ?? NOTION_BASE_URL;
  const doFetch = options.fetchImpl ?? fetch;
  if (!token) throw new KbError("No token given.");
  const knownPages = new Set<string>();
  return {
    allowPage: (id) => void knownPages.add(id),
    async send(method, path, body) {
      guardRequest(method, path, body, knownPages);
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}${path}`, {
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
    },
  };
}
