# Rules for agents

Shared rules for any AI provider working in this repo. Claude-only parts (advisor, model tiers, session tooling) live in `CLAUDE.md`.

## Project

- **Where this is going (ADR-25):** one kitchen app of our own, which replaced Mealie, Grocy and Actual Budget (switch-over done, legacy setup deleted in card S3). Recipes, meal plans, pantry staples with prices, shopping lists, money (ADR-27), a warehouse (ADR-28) and an MCP endpoint for Claude (ADR-26). Plan and tickets: Trello board "Personal Finance & Meal Planning System", one list per milestone.
- **Stack, copied from Setlist:** pnpm + turbo monorepo; `apps/web` (React + Vite, installable mobile-first) on Static Web Apps Free; `apps/api` (Node 24 Functions, Flex Consumption); Azure SQL free tier; Key Vault; Terraform in `infra/`, deployed through GitHub OIDC. Subscription My-VibeCode, region `centralus`, resource groups `rg-kitchen-<env>`. Sign-in is Microsoft Entra, Adam only; the data model has a `household`.
- **Environments:** merges to `main` deploy to Dev on their own. Every Prod deploy waits for Adam's approval in the `prod` GitHub Environment.
- Pinned versions only: Docker images, npm packages, Terraform providers. Dependabot bumps them. Never `latest`.
- Docs: Notion page "Home Server". Update it, and the Trello cards, when something changes.
- Decisions: Notion database "Decisions" under Home Server (https://app.notion.com/p/9ff4eae7895e41f5b290222abad9a118). Check it before changing how things work; a new decision is a new ADR page (Proposed, then Accepted), never an edit to an accepted one. Cite the ADR number and Trello card in PR descriptions.

## Secrets and private data

- Secrets live in Key Vault. Never in git, chat, app settings or skills.
- **Never in the repo:** real data (the household's recipes, receipts and money figures), account IDs (subscription, tenant, object IDs) and unpatched weaknesses. Tests and docs use made-up fixtures.
- **Security findings** go to the parent session, or to Adam directly, in chat. They never go in the repo, GitHub or Trello.

## Skills

Each skill is one file, `.claude/skills/<name>/SKILL.md`. For a task in the table, read that file and follow it.

| Task | Skill |
|---|---|
| A question session before building, so the plan matches what Adam wants | `grill-me`, or `grill-with-docs` when `GLOSSARY.md` or an ADR may change |
| Turn a conversation into a spec on a Trello card | `to-spec` |
| Break a plan or spec into Trello cards with Steps checklists | `to-tickets` |
| Build a feature or fix a bug test-first | `tdd` |
| A hard bug, or something broken, throwing or slow | `diagnosing-bugs` |
| Design a module's interface or find where a seam goes | `codebase-design` |
| Find places to deepen modules across the codebase | `improve-codebase-architecture` |
| Review a branch against the repo's standards and its card | `code-review` |
| Write a PR body | `pr` |
| Edit `GLOSSARY.md` or record an ADR | `domain-modeling` |
| Question-asking loop that `grill-me`, `grill-with-docs` and `domain-modeling` call | `grilling` |

Engineering skills from Matt Pocock's set live in `.claude/skills` (see `.claude/skills/README.md`; ADR-21).

### Issue tracker

Trello: cards are tasks, a "Steps" checklist holds the subtasks (ADR-20). See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `GLOSSARY.md` at the root (created lazily); ADRs only in the Notion Decisions database. See `docs/agents/domain.md`.

## Working with agents

A ticket is a Trello card labelled `Claude can do`, shaped as in `docs/agents/issue-tracker.md`. The card brief template is `docs/agents/card-brief-template.md`. A card is startable when every card on its `Needs:` line has its PR merged (ADR-29). Logs, the timer watchdog, the SQL firewall script and `configure-github.sh` are described in `infra/README.md`; read it before changing or checking Azure.

### Talking to Adam

- **Exact names.** In steps for Adam, write every button, tab, field, vault, secret, link and message in full, exactly as it appears on screen or in the repo. Read the label from `apps/web/src` or `infra/` first. When a value can't be known (a generated suffix, a secret), say so and say how he can recognise it.
- **Ask for a ticket.** The moment Adam spots a problem, bug or confusing step, ask "Make a ticket for this?" before carrying on. On yes, run the ticket workflow: `grill-me` (or `grill-with-docs` when `GLOSSARY.md` or an ADR may change), then `to-spec`, then `to-tickets`, naming and recommending each next skill; never draft a card before the grilling ends. A session that only reads leaves the spec in the shared notes folder and tells the parent.
- **Ask the session that has it.** When Adam asks about something that is not in this session (a parent's caveats, another session's steps, a note), look in the shared notes folder, then message the session that has it with `SendMessage` (a child asks its parent) and relay the answer. Never reply that you cannot see it and stop.
- **Content in chat.** Show findings, drafts, ADR text, specs and plans in the chat, never only in a file. Short content goes in full. Long content gets a summary of about 10 lines and a prompt to show the full text; show it when he says yes. A file in the shared notes folder is only an extra copy for hand-over, with its path on the last line.
- **Suggest the skill.** For an important decision, don't hand him a shortlist and wait for a quick pick. Name the fitting skill (`grill-me`, `to-spec`, `to-tickets`) and say what it would do. He types the slash command himself, because those skills must be called explicitly, but the agent must still suggest it before going its own way.
- **Decide small, ask big.** Decide small choices (names, wording, order) and list them in one line. Ask about anything that changes behaviour, costs money or is hard to undo.
- **Result first.** Open each report with one sentence: done, blocked, or what he must decide. Then details, with no recap of what he knows.
- **End of a turn.** Finish with three short lines: what is done, what is not done, and his next step (or "nothing").

### Roles

- **Parent session (quarterback).** Runs the board, proposes or starts child sessions, answers the children's questions or passes them to Adam, reviews each pull request, and keeps the Trello cards and the Notion Home Server page up to date. It never writes ticket code. The only files it changes itself are agent and planning docs such as `AGENTS.md`, `CLAUDE.md` and `docs/agents/`.
- **Child session.** Builds exactly one card, on one branch, ending in one pull request.
- **Walkthrough session.** Takes Adam through one card's `[Adam]` steps (see "Walkthroughs").
- **Subagents.** Short helper jobs inside a turn only: checking a fact on a web page, searching the code, an independent review. Never a card.

### Running the board

- When Adam says **"run the board"**, the parent starts a child for each startable `Claude can do` card, oldest milestone first, and starts the next one after each merge. It closes cards out first (see "Closing out cards"). It stops when nothing is startable, everything left needs Adam, or the limit below is reached, and reports what's waiting on him. Nothing runs on a schedule.
- **Limit (ADR-36):** while more than 5 cards wait on Adam, no new card starts. A card waits on Adam when its PR is merged and its next unchecked step is an `[Adam]` step he can do now. A card that unblocks a waiting check or fixes something broken may still start, and Adam can override the limit for any card.
- At most two children run at once, each on its own files. Walkthrough sessions don't count.
- Each child runs locally in its own git worktree, branched from the latest `main`, with a fresh context. The brief gives the card URL and lists the steps below.

### How a child builds a card

1. Move the card to Doing. Read it (description, Steps, comments), the ADRs it links, `GLOSSARY.md` and `AGENTS.md`.
2. Do the card's `[Claude]` steps. Build test-first with the `tdd` skill against fixtures. Typecheck and run single test files often, and the full suite at the end.
3. Review the diff with the `code-review` skill and fix what it finds.
4. Rebase onto the latest `main`, fix any conflicts, and rerun the tests.
5. Commit, push, and open a pull request named after the card, using `.github/pull_request_template.md` (`Card:`, `Decision:`), with the card's `Done when:` line as a checklist. Check off the card's finished `[Claude]` steps.
6. Wait for CI to pass, then report back to the parent.

### When a child stops and asks

A child decides everything else itself, but asks the parent first:

- before running Terraform `apply`, or anything that touches Prod
- before touching real data, bank sync, Key Vault, `.env`, API tokens or anything else secret
- before creating or changing anything that could cost money (Azure resources, paid services, Anthropic API calls)
- before changing GitHub, Azure, Trello board or Notion settings
- before signing in to anything, or changing which account `gh`, git or `az` uses (see "Accounts" below)
- before anything destructive (deleting data, resources, cards or branches, data-dropping migrations, force pushes)
- when the card is unclear, or conflicts with an ADR or the glossary; a new decision goes to the parent as a proposed ADR
- when the same blocker has failed twice

The parent passes on to Adam whatever only he can decide.

### Review and merge

- A different model than the one that built the card reviews every pull request. Claude's advisor, described in `CLAUDE.md`, is an extra on top of that.
- The parent reviews every pull request:
  - CI checks pass
  - the card's `Done when:` line is met
  - a `code-review` run against `main` covers the repo's standards and the card
- **Files Adam merges himself:** `.github/`, `infra/`, database migrations and grants, money and Plaid code, authentication (sign-in, OAuth, the MCP auth layer), and these agent rules (`AGENTS.md`, `CLAUDE.md`, `docs/agents/`). `.github/CODEOWNERS` lists them, and `main` won't merge a PR touching any of them until Adam approves it on GitHub, whatever its labels say (ADR-33).
- **Auto-merge:** a PR whose card has the `Auto-merge OK` label and touches none of those files merges once CI and the review pass. The parent turns on GitHub auto-merge for it and tells Adam in one line.
- **Everything else:** the parent reports the result to Adam in one short message, recommending merge or fix first, and naming anything he must do after the merge. Nothing is posted on GitHub unless Adam asks.
- Findings go back to the child that built the card, which fixes them on the same branch and reports again. Children never merge.
- After a merge, the card stays out of Done until its `[Adam] Verify` step is checked.

### Closing out cards (ADR-36)

The parent does this at "run the board", before starting any child, and again after each merge. It needs no go-ahead.

1. On each card in Doing, tick the steps that a merged PR or a deploy run proves. Where a step mixes a proven action with an unproven one, split it and tick the proven part.
2. Set `Needs Adam` or `Claude can do` from the next unchecked step, and remove the other.
3. Look for failures: scheduled GitHub workflows (`gh run list --event schedule`). A failure gets a `[Claude]` step on its card, or a card proposed to Adam.
4. Send Adam one list of the `[Adam]` steps he can do now, grouped by where he does them (phone, laptop, Azure portal, Claude chat), with a link to each open walkthrough. He never has to open Trello.
5. When he says what passed, tick those steps and add a dated comment with what he saw. Never tick a step before it could have happened.
6. Read `corrections-log.md` (see "Corrections"). A correction reaches the bar on its second occurrence; a restated rule counts as the second, and Adam saying "make this a rule" is enough alone. Route it to the lightest home that works: a test or CI check, an `AGENTS.md` or `CLAUDE.md` line, a skill edit, a card template change, or memory. Open one small PR per rule, never batched; it names the correction in general terms, the line it replaces (or why none can go) and records the merge date. A rule counts as working after 10 child sessions or 30 days without recurrence, whichever is later; a recurrence reopens it. Add one line to the close-out message, for example "2 rules proven, 1 reopened". Each quarter, delete rules nobody has been corrected on.

### Corrections (ADR https://app.notion.com/44463e74b54e816c9f49fba943417350)

- A correction is a PR sent back, a walkthrough step that failed or confused Adam, a chat correction, or a rule he restates (the strongest signal).
- The agent that sees one appends a line to `corrections-log.md` in the shared notes folder (outside the repo, never committed): date, session or card, what happened, what Adam wanted, kind (PR, walkthrough, chat, restated). A "rule:" prefix from Adam marks emphasis and is never required.
- Before the parent archives a child session it asks one retro turn: what Adam had to correct, what was slow or confusing, and one thing to change, pre-filled from the log. Walkthrough sessions get a shorter version; subagents and the parent get none. Silence means nothing to add; never ask twice.

### Walkthroughs (ADR-37)

Adam's own steps get sessions too, so they move alongside the building.

- After a close-out, the parent starts (not just proposes) a walkthrough for each card whose next unchecked step is an `[Adam]` step he can do now, oldest milestone first, until 3 are open. It checks the linked sessions first: one per card. ADR-36's limit doesn't hold walkthroughs back.
- Each walkthrough only reads: no edits to the repo, Trello or Notion, and no commands that start or stop apps. While one is open, the parent does its own branches in a separate worktree.
- The brief has it:
  - read the card, and check screen names against `apps/web/src`
  - give one step at a time, say what Adam should see, and wait for his answer
  - keep real data out of Dev, and have him type passwords, tokens and the ntfy topic only into the app itself
  - give him Azure commands to run himself
  - ask for the exact error when a step fails
  - end each turn saying what passed, failed or isn't done yet
  - follow "Talking to Adam"
- The parent records what passed, as in "Closing out cards" step 5, then archives the session and starts the next.
- A step that has to wait (tomorrow's sync, a day after sign-in) gets its session at the first close-out after it can be done.

### Accounts (ADR-33)

- Agents work on GitHub as the agent account, a machine user with Write access to this repo only. It can push branches, open PRs, turn on auto-merge and start workflows. It can't change settings, merge Adam's files without his approval, or approve a Prod deployment.
- Agents never sign in as Adam, never ask for his tokens or passwords, and never run `gh auth login`, `gh auth switch` or `az login` themselves.
- Azure CLI is signed out in agent sessions. When the parent needs an Azure check or change, it gives Adam the exact command and he runs it, then signs out again. Cloud Shell works when the laptop's connection drops. Adam runs `configure-github.sh` himself, signed in as himself, because the agent account can't change environment variables.
- Any Prod deployment waiting for approval that Adam didn't ask for is an incident: the parent tells Adam and doesn't explain it away.

### After a merge

Adam has given the parent standing permission to do these without asking each time:

- pull `main`
- delete the merged branch locally and on GitHub
- remove the child's worktree
- archive the child session, after its retro turn (see "Corrections")
