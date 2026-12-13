import { describe, expect, it, vi } from "vitest";
import { createAlert } from "./alert.js";
import { runBankSyncTimer } from "./timer.js";

const DETAIL = "First Platypus Bank ••0000: the login details of this item have changed (access-sandbox-5c2c0ec8-1111-4222-8333-444455556666)";

describe("daily bank sync timer", () => {
  it("sends the generic alert when the database can't be reached, and keeps the reason in the log", async () => {
    const posts: { url: string; init: RequestInit | undefined }[] = [];
    const alert = createAlert({ KITCHEN_ALERT_NTFY_TOPIC: "kitchen-test-topic" }, async (url, init) => {
      posts.push({ url, init });
      return new Response("{}");
    });
    const logs: string[] = [];
    const services = { plaid: vi.fn(), vault: { save: vi.fn(), read: vi.fn(), checkWritable: vi.fn() }, alert };

    await expect(runBankSyncTimer(() => Promise.reject(new Error(DETAIL)), services, { info: (m) => logs.push(m), error: (m) => logs.push(m) })).rejects.toThrow("First Platypus Bank");

    expect(posts.map((p) => p.init?.body)).toEqual(["Bank sync failed. Open Money → Banks."]);
    for (const secret of ["First Platypus Bank", "0000", "the login details", "5c2c0ec8"]) expect(JSON.stringify(posts)).not.toContain(secret);
    expect(logs.join("\n")).toContain("the login details");
  });
});
