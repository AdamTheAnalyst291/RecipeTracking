import { errorText, type BankLog } from "./log.js";
import { sendBankSyncFailedAlert, syncBanks, type SyncDeps } from "./sync.js";

type Stores = Pick<SyncDeps, "banks" | "money">;

/** The daily timer's work (card $2): open the database, then sync every connected bank. */
export async function runBankSyncTimer(
  openStores: () => Promise<Stores>,
  services: Pick<SyncDeps, "plaid" | "vault" | "alert">,
  log: BankLog,
): Promise<void> {
  let stores: Stores;
  try {
    stores = await openStores();
  } catch (error) {
    // No database means no sync at all, which is worth a phone alert too.
    log.error(`Bank sync couldn't reach the database: ${errorText(error)}`);
    await sendBankSyncFailedAlert(services.alert, log);
    throw error;
  }
  const summary = await syncBanks({ ...stores, ...services, log });
  log.info(`Bank sync: ${summary.banks} bank(s), ${summary.failed} failed, ${summary.added} new, ${summary.updated} updated, ${summary.withdrawn} withdrawn`);
}
