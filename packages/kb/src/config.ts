// The only Notion places this tool can write to (ADR-43). The ids are the Knowledge base's two
// databases; they are not secrets (the connection's token is). Option names are copied from the
// databases: a name Notion does not know would silently add a new option, so every select value
// is checked against these lists first.

export const NOTION_VERSION = "2025-09-03";
export const NOTION_BASE_URL = "https://api.notion.com";
export const TOKEN_VARIABLE = "NOTION_KB_TOKEN";

export const LESSONS_DATA_SOURCE_ID = "44563e74-b54e-8130-b2eb-000bbf83d78f";
export const PROJECT_DOCS_DATA_SOURCE_ID = "44563e74-b54e-812c-b0ef-000bc7b09d09";
export const ALLOWED_DATA_SOURCES: readonly string[] = [LESSONS_DATA_SOURCE_ID, PROJECT_DOCS_DATA_SOURCE_ID];

// Pages outside the Knowledge base that the outside-page check tries to reach: "Home Server" and the
// "Decisions" database page. Adam confirms in Notion that they still exist and are not under the
// Knowledge base; a deleted page would answer not-found too and make the check pass for nothing.
export const OUTSIDE_PAGE_IDS: readonly string[] = ["40463e74-b54e-8114-a406-c8b736a04748", "9ff4eae7-895e-41f5-b290-222abad9a118"];

export const AREAS = ["Azure", "Auth", "Terraform", "CI", "API", "Database", "Web", "Agents", "Testing"] as const;

export const LESSON_OPTIONS = {
  kind: ["Learned", "Went wrong", "Do next time"],
  project: ["Kitchen app", "Any project"],
  status: ["Draft", "Current", "Out of date"],
} as const;

export const PROJECT_DOC_OPTIONS = {
  project: ["Kitchen app"],
  type: ["Architecture", "Walkthrough", "Explainer", "Glossary", "How to debug", "Checklist"],
  reviewedBy: ["Opus", "Sonnet", "Haiku", "Other model"],
  explainedBack: ["Not yet", "Quizzed", "Passed"],
} as const;
