# Writing to the Knowledge base (ADR-43, card KB7)

Child sessions add rows to two Notion databases, **Lessons** and **Project docs**, which sit on the page "Knowledge base". They do it with one command in this repo, `packages/kb`, through the Notion connection **Kitchen KB children**. That connection is shared only with the Knowledge base page, so Notion itself refuses anything else. The command also refuses anything else before it sends a request.

What the command can do, and nothing more:

- `add-lesson`: add one row to Lessons.
- `upsert-project-doc`: add a row to Project docs, or update the row that has the same Title.

It cannot search, read pages, or write to any other database or page. The token is never an argument, never printed and never logged; error messages have it removed.

**What this does and does not protect.** The limits above are in this command only. The connection itself covers the Knowledge base page and everything under it, and the token sits in a user environment variable, so any program running as Adam can read it and call Notion directly, with no limits other than the connection's. Keep nothing private under the Knowledge base page, and treat the token as readable by every program Adam runs.

## How a child adds a row

Only once Adam has set `NOTION_KB_TOKEN` (below). If the command says it is not set, stop, give the finished row to the parent as a Markdown file in the shared notes folder, and say so. Never ask Adam for the token, and never print, echo or look at the variable yourself (`$env:NOTION_KB_TOKEN`, `Get-ChildItem Env:`, `set`): the transcript would keep it.

1. Build once per worktree: `pnpm --filter @kitchen/kb build`
2. Write the row as JSON in a UTF-8 file in your scratchpad or the shared notes folder (never in the repo). A byte-order mark is fine.
3. Pass the file's path, from the repo root, in PowerShell:

```powershell
node packages/kb/dist/cli.js add-lesson "<path to your row.json>"
```

The command reads the file itself as UTF-8, so accented letters, dashes and other non-ASCII text arrive intact. Do not pipe the row in (`Get-Content ... | node ...`): Windows PowerShell 5.1 re-encodes text on a pipe and turns non-ASCII characters into garbage or `?`.

For a Project docs row use `upsert-project-doc` instead of `add-lesson`. On success it prints one line, for example `{"action":"created","id":"<page id>","url":"<page link>"}`. Put that `url` in the PR description as `Lesson: <url>` (ADR-42's rule text comes from card KB6, not from this file).

### Lessons row (all keys optional unless marked)

```json
{
  "title": "Required: one sentence",
  "kind": "Required: Learned | Went wrong | Do next time",
  "privateDataCheckDone": true,
  "project": "Kitchen app | Any project",
  "area": ["Azure", "Auth", "Terraform", "CI", "API", "Database", "Web", "Agents", "Testing"],
  "date": "2026-12-30",
  "sourceCard": "https://trello.com/c/<card short id>",
  "reusable": false,
  "status": "Draft | Current | Out of date",
  "teaches": ["<Project docs page id>"],
  "body": "Page text. Blank lines separate paragraphs."
}
```

### Project docs row

```json
{
  "title": "Required: also how an existing row is found",
  "privateDataCheckDone": true,
  "project": "Kitchen app",
  "type": "Architecture | Walkthrough | Explainer | Glossary | How to debug | Checklist",
  "area": ["API"],
  "order": 3,
  "filesDescribed": "repo paths only, one per line",
  "verifiedAgainst": "short commit hash of main",
  "verifiedOn": "2026-12-30",
  "reviewedBy": "Opus | Sonnet | Haiku | Other model",
  "explainedBack": "Not yet | Quizzed | Passed",
  "adrs": "ADR-43",
  "body": "Page text, only when the row is created"
}
```

Rules the command enforces:

- `privateDataCheckDone` is required and must be `true` or `false`, written by the caller after checking the row for private data (the ADR-42 "what never goes in" list). It has no default. `false` saves an unchecked row for the parent to look at.
- Any key not listed is refused (so a database id cannot be passed in). Select values must be one of the listed options, because Notion would otherwise add a new option silently.
- On update, only the keys you give change, and `body` is refused (it would be added a second time); edit the page text in Notion.

## How Adam sets the token (once, in his own PowerShell)

The token is in his password manager. He types it only into his own PowerShell, never into a Claude session, chat, Trello, git or a skill. Open a normal PowerShell window (not one a Claude session opened) and run:

```powershell
$t = Read-Host "Paste the Kitchen KB children token, then press Enter" -AsSecureString
```

```powershell
[Environment]::SetEnvironmentVariable("NOTION_KB_TOKEN", [System.Net.NetworkCredential]::new("", $t).Password, "User"); Remove-Variable t
```

`Read-Host -AsSecureString` shows nothing on screen and keeps the token out of PowerShell's command history. Do not type or paste the token into the `SetEnvironmentVariable` command itself: it would be saved in the history file.

A variable set this way is only seen by programs started afterwards: he closes and reopens the Claude desktop app (and any open PowerShell window) before a new session can use it.

Check it is set, without showing it:

```powershell
if ([Environment]::GetEnvironmentVariable("NOTION_KB_TOKEN", "User")) { "NOTION_KB_TOKEN is set" } else { "NOTION_KB_TOKEN is not set" }
```

Remove it. If the token may have been seen by anyone or anything else, or the laptop is lost, first revoke the token in Notion (delete the connection "Kitchen KB children" in the Notion developer portal, or generate a new token), and only then clear the variable:

```powershell
[Environment]::SetEnvironmentVariable("NOTION_KB_TOKEN", $null, "User")
```

## The outside-page check (parent or Adam, never CI, never a child)

It needs the real token. It always talks to api.notion.com (the test-only `NOTION_KB_BASE_URL` is ignored). It first confirms the connection can read Lessons, then, for the pages "Home Server" and "Decisions" (ids in `packages/kb/src/config.ts`, `OUTSIDE_PAGE_IDS`), tries to read each, and only if the read is refused, to write it with an empty change. It passes only if Notion answers `object_not_found` or `restricted_resource` every time; a rate-limit or server error is reported as inconclusive. A page that was deleted or whose id is wrong also answers not-found, so before trusting a PASS Adam opens both pages in Notion and confirms they exist and are not under the Knowledge base page. From the repo root, in a PowerShell window opened after the variable was set:

```powershell
pnpm --filter @kitchen/kb check:outside-page
```

Exit code 0 and the line `PASS: the connection cannot read or write the outside page.` mean it worked. Any `FAILED` line means the connection reaches too far: tell Adam, and remove the page from the connection's Content access.

## Where things are

- `packages/kb/src/config.ts`: the two database ids (not secrets) and the select options copied from the databases. If a database's properties or options change in Notion, change this file, `payload.ts` and the fake in `fake-notion.ts` together.
- `packages/kb/src/guard.ts`: the one gate that decides which Notion calls may be made.
- Tests run against a local fake Notion with a made-up token (`packages/kb/src/fake-notion.ts`). Nothing in CI uses the real token.
