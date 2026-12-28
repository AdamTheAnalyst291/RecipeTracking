# Card brief template

The brief a child session gets for one card. It is plain text, so Claude Code, Codex or any other tool can start a card from it. The parent fills it and pastes it as the child's first message. Rules live in `CLAUDE.md` (and `AGENTS.md`); the brief carries the card and points to those rules.

## How the parent fills it

From a Trello card (ADR-20):

1. Read the card with the Trello connector: description, **Steps** checklist, comments.
2. Copy the card URL, the description (from `Needs:` to `Done when:`) and the Steps items, each with its checked state.
3. Copy the ADR numbers from the `Decision:` line. Open each in the Notion Decisions database and add a one-line summary.
4. Pick the model tier from "Running the board" in `CLAUDE.md`: Simple, Normal, or Auth, money and infra.
5. Paste the current stop-and-ask list from "When a child stops and asks" in `CLAUDE.md`, and the file list from `.github/CODEOWNERS`.
6. Say which files the card changes and whether any of them is a file Adam merges himself.

From a GitHub issue (later): the issue URL replaces the card URL, the issue body replaces the description, and its task list replaces Steps. Everything else stays the same.

Tool-specific lines (starting a session, advisor, Auto-fix) go in the optional last section only, so other tools can skip them.

## Template

Copy from the line below to the end of the file, then replace every placeholder in angle brackets.

```text
BRIEF: <card code>: <card title>

Card: <Trello card URL or GitHub issue URL>
Model tier: <Simple | Normal | Auth, money and infra> (<one line on why>)
Branch: <branch name>, from the latest main
Result: one pull request, opened from .github/pull_request_template.md

READ FIRST
- CLAUDE.md (and AGENTS.md if it exists)
- docs/agents/issue-tracker.md
- GLOSSARY.md
- <other files this card touches>

CARD TEXT
<paste the description, Needs: line through Done when: line>

STEPS (do the [Claude] steps; the [Adam] steps are his)
- [ ] <step 1>
- [ ] <step 2>

DECISIONS
- ADR-<n>: <title>. <one-line summary>.

FILES YOU CHANGE
<paths>. Files Adam merges himself: <paste the matching paths from .github/CODEOWNERS, or "none of these">.

STOP AND ASK THE PARENT BEFORE
<paste the list from "When a child stops and asks" in CLAUDE.md>

BUILD
1. Do the [Claude] steps test-first where there is code.
2. Run the checks the card names, then the full test suite.
3. Review your diff against the card's Done when line.
4. Rebase onto the latest main.
5. Open the pull request. Put Card: and Decision: at the top, and the Done when line as a checklist.
6. Wait for CI to pass, then report: pull request link, what passed, what is left.

OPTIONAL, CLAUDE CODE ONLY
- Consult the advisor before a design choice and before reporting done (skip on Auth, money and infra cards).
- Turn on Auto-fix for the pull request.
```

## Worked example

Made-up card, made-up content. It shows the shape only.

```text
BRIEF: X1: Add a "last cooked" date to the recipe card

Card: https://trello.com/c/AbCdEfGh
Model tier: Normal (app code and tests, no auth, money or infra)
Branch: claude/x1-last-cooked, from the latest main
Result: one pull request, opened from .github/pull_request_template.md

READ FIRST
- CLAUDE.md (and AGENTS.md if it exists)
- docs/agents/issue-tracker.md
- GLOSSARY.md
- apps/web/src/recipes/RecipeCard.tsx and its test

CARD TEXT
Needs: nothing

Recipe cards show when a recipe was last cooked, so Adam can pick something he has not made lately.

Decision: ADR-99.
Auto-merge: yes (app code only)
Done when: a fixture recipe with a cooked date shows "Last cooked 3 March" on its card, a recipe never cooked shows "Not cooked yet", and CI passes.

STEPS (do the [Claude] steps; the [Adam] steps are his)
- [ ] [Claude] Add the date line to RecipeCard with tests against fixtures
- [ ] [Claude] Open the pull request
- [ ] [Adam] Verify: open the Recipes screen in Dev and see the line on the sample recipe

DECISIONS
- ADR-99: Recipe cards show cooking history. Dates come from the cook log; the card only displays them.

FILES YOU CHANGE
apps/web/src/recipes/RecipeCard.tsx and RecipeCard.test.tsx. Files Adam merges himself: none of these.

STOP AND ASK THE PARENT BEFORE
<the list pasted from "When a child stops and asks" in CLAUDE.md>

BUILD
1. Do the [Claude] steps test-first where there is code.
2. Run the checks the card names, then the full test suite.
3. Review your diff against the card's Done when line.
4. Rebase onto the latest main.
5. Open the pull request. Put Card: and Decision: at the top, and the Done when line as a checklist.
6. Wait for CI to pass, then report: pull request link, what passed, what is left.

OPTIONAL, CLAUDE CODE ONLY
- Consult the advisor before a design choice and before reporting done.
- Turn on Auto-fix for the pull request.
```
