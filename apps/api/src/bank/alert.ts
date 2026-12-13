/**
 * A phone alert through ntfy.sh (card $2). The topic is configuration (`KITCHEN_ALERT_NTFY_TOPIC`,
 * a Key Vault reference): anyone who knows a topic's name can read it, so it stays out of git.
 *
 * Knowing the name is also enough to read the messages and to post fake ones, so every alert is
 * one of the fixed texts below (card SEC6). A caller picks one and can't add to it: no
 * institution, account, error message or token. An alert only says where to look, and never
 * asks anyone to sign in or reconnect from the notification itself.
 */
const ALERTS = {
  bankSyncFailed: { title: "Kitchen bank sync failed", body: "Bank sync failed. Open Money → Banks." },
  receiptReminder: { title: "Log your receipts", body: "Time to log this week's receipts." },
} as const;

export type Alert = (kind: keyof typeof ALERTS) => Promise<void>;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const TOPIC = /^[A-Za-z0-9_-]{1,64}$/;

export function createAlert(env: Record<string, string | undefined>, fetchFn: Fetch = fetch): Alert {
  return async (kind) => {
    const topic = env.KITCHEN_ALERT_NTFY_TOPIC?.trim() ?? "";
    // Checked here, not at start-up, so a missing topic fails the alert loudly in the log
    // without stopping the sync itself.
    if (!TOPIC.test(topic)) throw new Error("KITCHEN_ALERT_NTFY_TOPIC is not set to a topic name (letters, digits, - and _)");
    const { title, body } = ALERTS[kind];
    const response = await fetchFn(`https://ntfy.sh/${topic}`, {
      method: "POST",
      headers: { Title: title, Priority: "high", Tags: "bank" },
      body,
    });
    if (!response.ok) throw new Error(`ntfy refused the alert (HTTP ${response.status})`);
  };
}
