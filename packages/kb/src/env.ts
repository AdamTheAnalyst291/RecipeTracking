import { NOTION_BASE_URL, TOKEN_VARIABLE } from "./config.js";
import { KbError } from "./errors.js";

export const SETUP_DOC = "docs/agents/notion-knowledge-base.md";

export const MISSING_TOKEN_MESSAGE =
  `${TOKEN_VARIABLE} is not set. Only Adam sets it, once, in his own PowerShell (steps: ${SETUP_DOC}). ` +
  "Never paste or type the token into chat, git, Trello, a skill or a command you run for him, and do not ask him for it. " +
  "Until it is set, give the finished row to the parent session as a Markdown file in the shared notes folder.";

/** Reads the token and the Notion address from the environment. The token never comes from an argument. */
export function resolveEnv(env: Record<string, string | undefined>): { token: string; baseUrl: string } {
  const token = env[TOKEN_VARIABLE]?.trim();
  if (!token) throw new KbError(MISSING_TOKEN_MESSAGE);
  return { token, baseUrl: resolveBaseUrl(env.NOTION_KB_BASE_URL) };
}

/** Notion, or (for tests) a loopback address. Anything else would send the token somewhere else. */
export function resolveBaseUrl(value: string | undefined): string {
  if (value === undefined || value === "") return NOTION_BASE_URL;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new KbError("NOTION_KB_BASE_URL is not a web address.");
  }
  const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  const notion = url.origin === NOTION_BASE_URL;
  if (!loopback && !notion) throw new KbError("NOTION_KB_BASE_URL may only be https://api.notion.com or a local test address.");
  return url.origin;
}
