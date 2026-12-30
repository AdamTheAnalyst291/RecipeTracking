#!/usr/bin/env node
// The outside-page check (ADR-43). Needs the real NOTION_KB_TOKEN, so it is not run in CI and a
// child does not run it: the parent or Adam does, once, after the variable is set.
//   pnpm --filter @kitchen/kb check:outside-page
// It always talks to api.notion.com: NOTION_KB_BASE_URL is ignored here, so a local fake can never
// produce a PASS.
import { pathToFileURL } from "node:url";
import { resolveEnv } from "./env.js";
import { KbError } from "./errors.js";
import { runOutsidePageCheck } from "./outside-page.js";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { token } = resolveEnv({ ...process.env, NOTION_KB_BASE_URL: undefined });
    const result = await runOutsidePageCheck({ token });
    console.log(result.lines.join("\n"));
    process.exitCode = result.ok ? 0 : 1;
  } catch (e) {
    console.error(e instanceof KbError ? e.message : "Unexpected error.");
    process.exitCode = 1;
  }
}
