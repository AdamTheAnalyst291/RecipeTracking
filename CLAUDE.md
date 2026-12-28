# Notes for Claude

The shared rules for every agent are in `AGENTS.md`, loaded here:

@AGENTS.md

This file holds only what applies to Claude.

## Claude session tooling

### Models and the advisor

- Models (ADR-29, refined by ADR-35). Every session has Claude Opus 5.5 as its advisor, from `advisorModel` in the committed `.claude/settings.json`. The parent picks each child's main model with `start_session`'s `model` and says which tier it chose in the brief:
  - **Simple** cards (docs, config or copy only; nothing touching auth, money, infra, migrations or code-owned files other than docs): Claude Haiku 5.5. If the child hits the same blocker twice, or review finds problems in its PR, the parent restarts the card on Sonnet in a new session.
  - **Normal** cards: Claude Sonnet 5.5.
  - **Auth, money and infra** cards: Claude Opus 5.5. The brief says not to consult the advisor, because it is the same model.
- The parent runs on Claude Sonnet 5.5 (Adam picks it when he starts the session). It switches to Opus with `/model opus` only to review auth, money and infra PRs. Subagents use Claude Haiku 5.5 or Claude Sonnet 5.5; their briefs say to consult the advisor only when truly stuck.
- Haiku and Sonnet children's briefs say to consult the advisor before a design choice, before anything touching security or money correctness, and before reporting the PR done. Instructions are the only way to raise or lower how often a session calls the advisor. `/advisor off` writes to user settings, so never use it to turn the advisor off for one session.
- To turn the advisor off, remove `advisorModel` from `.claude/settings.json`. To turn it off on one machine only, set `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1`.

### Sessions

- A child turns on Auto-fix for its pull request before it waits for CI (the last step of "How a child builds a card" in `AGENTS.md`).
- Each walkthrough session runs on Claude Sonnet 5.5 in the main checkout (`use_worktree: false`).
