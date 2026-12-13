import { describe, expect, it, vi } from "vitest";
import { createAlert } from "./alert.js";

// A made-up topic; the real one is a Key Vault secret.
const TOPIC = "kitchen-test-topic-0000";

const post = async (kind: Parameters<ReturnType<typeof createAlert>>[0]) => {
  const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}", { status: 200 }));
  await createAlert({ KITCHEN_ALERT_NTFY_TOPIC: ` ${TOPIC} ` }, fetchFn)(kind);
  expect(fetchFn).toHaveBeenCalledTimes(1);
  return fetchFn.mock.calls[0]!;
};

describe("phone alert through ntfy", () => {
  // The whole text of each alert, written out: a topic is public to anyone who knows its name,
  // so these say only where to look, never what happened or to sign in or reconnect from here.
  it.each([
    ["bankSyncFailed", "Kitchen bank sync failed", "Bank sync failed. Open Money → Banks.", "high", "bank"],
    ["receiptReminder", "Log your receipts", "Time to log this week's receipts.", "high", "bank"],
  ] as const)("posts the fixed text for %s to the configured topic", async (kind, title, body, priority, tags) => {
    const [url, init] = await post(kind);

    expect(url).toBe(`https://ntfy.sh/${TOPIC}`);
    expect(init).toEqual({ method: "POST", headers: { Title: title, Priority: priority, Tags: tags }, body });
  });

  it("refuses a topic that isn't a plain name, and reports a missing topic or a refused post as an error", async () => {
    const fetchFn = vi.fn(async () => new Response("no", { status: 429 }));
    await expect(createAlert({}, fetchFn)("bankSyncFailed")).rejects.toThrow(/KITCHEN_ALERT_NTFY_TOPIC/);
    await expect(createAlert({ KITCHEN_ALERT_NTFY_TOPIC: "a/../b" }, fetchFn)("bankSyncFailed")).rejects.toThrow(/KITCHEN_ALERT_NTFY_TOPIC/);
    await expect(createAlert({ KITCHEN_ALERT_NTFY_TOPIC: TOPIC }, fetchFn)("bankSyncFailed")).rejects.toThrow(/429/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
