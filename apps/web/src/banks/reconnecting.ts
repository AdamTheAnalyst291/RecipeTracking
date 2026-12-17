/**
 * Remembers, on this device, that a Reconnect is under way. If the app is closed before Plaid
 * Link reports back, as when Link goes blank on a phone (card $9), the Banks screen can still
 * run the sync that should have followed. Holds only the app's own bank id and a time.
 */
const KEY = "kitchen-reconnecting";
// Longer than signing in to a bank takes; after that, the daily sync or Sync now will do.
const FRESH_MS = 60 * 60 * 1000;

// Storage can be full or turned off. Reconnect works without it, so a failure is ignored.
const quietly = <T>(work: () => T): T | undefined => {
  try {
    return work();
  } catch {
    return undefined;
  }
};

export function startReconnecting(bankId: string): void {
  quietly(() => localStorage.setItem(KEY, JSON.stringify({ bankId, at: Date.now() })));
}

export function stopReconnecting(): void {
  quietly(() => localStorage.removeItem(KEY));
}

/** The bank whose Reconnect was cut short within the last hour, or null. Forgets it, so it's acted on once. */
export function takeInterruptedReconnect(): string | null {
  const saved = quietly(() => JSON.parse(localStorage.getItem(KEY) ?? "null") as { bankId?: unknown; at?: unknown } | null);
  stopReconnecting();
  if (typeof saved?.bankId !== "string" || typeof saved.at !== "number") return null;
  return Date.now() - saved.at < FRESH_MS ? saved.bankId : null;
}
