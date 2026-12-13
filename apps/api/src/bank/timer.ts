import { errorText, type BankLog } from "./log.js";
import { sendFailureAlert, syncBanks, type SyncDeps } from "./sync.js";

/** The daily timer's work (card $2): open the database, then sync every connected bank. */
export async function runBankSyncTimer(
  openStores: () => Promise<Pick<SyncDeps, "banks" | "money">>,
  services: Pick<SyncDeps, "plaid" | "vault" | "alert">,
  log: BankLog,
): Promise<void> {
  let stores: Pick<SyncDeps, "banks" | "money">;
  try {
    stores = await openStores();
  } catch (error) {
    // No database means no sync at all, which is worth a phone alert too.
    log.error(`Bank sync couldn't reach the database: ${errorText(error)}`);
    await sendFailureAlert(services.alert, log);
    throw error;
  }
  const summary = await syncBanks({ ...stores, ...services, log });
  log.info(`Bank sync: ${summary.banks} bank(s), ${summary.failed} failed, ${summary.added} new, ${summary.updated} updated, ${summary.withdrawn} withdrawn`);
}
