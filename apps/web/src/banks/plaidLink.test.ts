// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Banks } from "./Banks.js";
import { openPlaidLink } from "./plaidLink.js";
import { inMemoryBanksApi, sampleBank } from "./test-api.js";

interface LinkOptions {
  onSuccess(publicToken: string, metadata: { institution: { name: string } | null }): void;
  onExit(error: unknown): void;
}

/**
 * A stand-in for Plaid's link-initialize.js that keeps its order of events: when Link is done it
 * calls the app's callback, and only then hides its own full-screen iframe.
 */
const plaid = { log: [] as string[], options: undefined as LinkOptions | undefined, destroy: () => {} };
const link = {
  finish(institution: { name: string } | null = { name: "First Platypus Bank" }) {
    plaid.options?.onSuccess("public-sandbox-1", { institution });
    plaid.log.push("hidden");
  },
  close(error: unknown = null) {
    plaid.options?.onExit(error);
    plaid.log.push("hidden");
  },
};

/** Waits for Link to open, answering for Plaid's script, which jsdom doesn't fetch. */
const linkOpened = () =>
  vi.waitFor(() => {
    document.querySelector("script[src*='cdn.plaid.com']")?.dispatchEvent(new Event("load"));
    expect(plaid.log).toContain("open");
  });

async function open() {
  const outcome = openPlaidLink("link-update-b1");
  await linkOpened();
  // In an object, so awaiting open() does not also await the outcome.
  return { outcome };
}

beforeEach(() => {
  plaid.log = [];
  plaid.options = undefined;
  plaid.destroy = () => {};
  Object.assign(window, {
    Plaid: {
      create(options: LinkOptions) {
        plaid.options = options;
        return {
          open: () => plaid.log.push("open"),
          destroy: () => {
            plaid.log.push("destroyed");
            plaid.destroy();
          },
        };
      },
    },
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("opening Plaid Link", () => {
  it("lets Link hide itself before removing it, when the person finishes", async () => {
    const { outcome } = await open();
    link.finish();
    await expect(outcome).resolves.toEqual({ publicToken: "public-sandbox-1", institution: "First Platypus Bank" });
    await vi.waitFor(() => expect(plaid.log).toEqual(["open", "hidden", "destroyed"]));
  });

  it("lets Link hide itself before removing it, when the person closes it", async () => {
    const { outcome } = await open();
    link.close();
    await expect(outcome).resolves.toBeNull();
    await vi.waitFor(() => expect(plaid.log).toEqual(["open", "hidden", "destroyed"]));
  });

  it("says Link stopped when it closes with an error", async () => {
    const { outcome } = await open();
    link.close({ error_code: "INTERNAL_SERVER_ERROR" });
    await expect(outcome).rejects.toThrow(/stopped before/);
  });

  it("still reports that the person finished when removing Link fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    plaid.destroy = () => {
      throw new Error("The iframe is gone");
    };
    const { outcome } = await open();
    link.finish(null);
    await expect(outcome).resolves.toEqual({ publicToken: "public-sandbox-1", institution: null });
    await vi.waitFor(() => expect(console.error).toHaveBeenCalled());
  });
});

describe("Reconnect through Plaid Link", () => {
  async function reconnect() {
    const api = inMemoryBanksApi({ banks: [sampleBank({ needsReconnect: true })] });
    render(createElement(Banks, { api, openLink: openPlaidLink }));
    await userEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
    await linkOpened();
    return api;
  }

  it("syncs and stops asking to sign in again when the person finishes", async () => {
    const api = await reconnect();
    link.finish();
    expect((await screen.findByRole("status")).textContent).toMatch(/Synced: 2 new/);
    expect(api.calls).toEqual(["linkToken b1", "sync"]);
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
  });

  it.each([
    ["without an error", null],
    ["with an error", { error_code: "INTERNAL_SERVER_ERROR" }],
  ])("leaves the screen usable when Link closes %s", async (_how, error) => {
    const api = await reconnect();
    link.close(error);
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Reconnect" }).hasAttribute("disabled")).toBe(false));
    expect(screen.queryByRole("alert") !== null).toBe(error !== null);
    expect(plaid.log).toContain("destroyed");
    expect(api.calls).toEqual(["linkToken b1"]);
  });
});
