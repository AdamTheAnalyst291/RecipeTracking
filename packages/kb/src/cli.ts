#!/usr/bin/env node
// Child sessions add rows to the Knowledge base with this command (ADR-43, card KB7).
//   node packages/kb/dist/cli.js add-lesson < lesson.json
//   node packages/kb/dist/cli.js upsert-project-doc < doc.json
// The row is JSON on stdin. The token is read from the NOTION_KB_TOKEN environment variable only,
// never from an argument, and is never printed. See docs/agents/notion-knowledge-base.md.
import { pathToFileURL } from "node:url";
import { createKbClient } from "./client.js";
import { resolveEnv } from "./env.js";
import { KbError, redact } from "./errors.js";

export interface CliIo {
  env: Record<string, string | undefined>;
  readStdin: () => Promise<string>;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const USAGE = "Usage: kitchen-kb add-lesson | upsert-project-doc   (row as JSON on stdin; token from the NOTION_KB_TOKEN environment variable)";

export async function runCli(args: string[], io: CliIo): Promise<number> {
  const [command, ...extra] = args;
  const fail = (message: string, token?: string) => {
    io.stderr(`${redact(message, token)}\n`);
    return 1;
  };
  if (command !== "add-lesson" && command !== "upsert-project-doc") return fail(USAGE);
  if (extra.length > 0) return fail(`Unexpected arguments. The row comes from stdin only. ${USAGE}`);
  let token: string | undefined;
  try {
    const env = resolveEnv(io.env);
    token = env.token;
    const client = createKbClient(env);
    let input: unknown;
    try {
      input = JSON.parse(await io.readStdin());
    } catch {
      return fail("The input on stdin is not valid JSON.", token);
    }
    const result = command === "add-lesson" ? await client.addLesson(input) : await client.upsertProjectDoc(input);
    io.stdout(`${JSON.stringify(result)}\n`);
    return 0;
  } catch (e) {
    return fail(e instanceof KbError ? e.message : "Unexpected error.", token);
  }
}

async function readAll(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli(process.argv.slice(2), {
    env: process.env,
    readStdin: readAll,
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
  });
}
