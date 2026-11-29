// The laptop's sync-error popover closes on Escape, as every other popover
// does. Its invisible scrim covers the whole page while it is open: on the
// rig (2026-10-24 to 10-30) a popover nothing could close kept the laptop
// off its page for the rest of the run, and six promises (#4, #7, #12, #13,
// #14, #23) went red behind it.
import { describe, it, expect, vi, afterEach } from "vitest";
import { tick } from "svelte";
import { render, cleanupAll } from "../../lib/ui/test-helper.js";

const api = vi.hoisted(() => ({
  syncStatus: vi.fn(() => Promise.resolve({ configured: true, enabled: true, last_error: "relay unreachable", last_sync_at_ms: Date.now() })),
  syncErrorHistory: vi.fn(() => Promise.resolve([{ at_ms: Date.now(), kind: "wire", message: "relay unreachable" }])),
}));
vi.mock("../../lib/api.js", () => api);
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("../../lib/responsive.js", () => ({ isPhoneViewport: () => false, watchPhoneViewport: () => () => {} }));

import SyncStatusPill from "../SyncStatusPill.svelte";

afterEach(cleanupAll);

async function settle(n = 4) {
  for (let i = 0; i < n; i++) { await new Promise((r) => setTimeout(r, 0)); await tick(); }
}

describe("SyncStatusPill", () => {
  it("closes its error popover, and the scrim over the page, on Escape", async () => {
    const { target } = render(SyncStatusPill, {});
    await settle();
    target.querySelector("button.pill").click();
    await settle();
    expect(target.querySelector(".popover")).not.toBeNull();
    expect(target.querySelector(".scrim")).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
    expect(target.querySelector(".popover")).toBeNull();
    expect(target.querySelector(".scrim")).toBeNull();
  });

  it("leaves other keys alone while the popover is open", async () => {
    const { target } = render(SyncStatusPill, {});
    await settle();
    target.querySelector("button.pill").click();
    await settle();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    await settle();
    expect(target.querySelector(".popover")).not.toBeNull();
  });
});
