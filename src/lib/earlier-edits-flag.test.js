import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./api.js", () => ({
  getSetting: vi.fn(),
  setSetting: vi.fn(() => Promise.resolve()),
}));

import { getSetting, setSetting } from "./api.js";
import {
  parseEarlierEdits, loadEarlierEdits, earlierEditsAllowed, setEarlierEdits,
  subscribe, _resetEarlierEdits, EARLIER_EDITS_KEY, followSyncPulls,
} from "./earlier-edits-flag.js";

beforeEach(() => {
  _resetEarlierEdits();
  vi.clearAllMocks();
});

describe("edit earlier pages, the setting", () => {
  it("is off unless the stored value says true", () => {
    // Off by default (story S3): a page from last week stays as it was
    // until the writer asks otherwise.
    expect(parseEarlierEdits(null)).toBe(false);
    expect(parseEarlierEdits("false")).toBe(false);
    expect(parseEarlierEdits("true")).toBe(true);
  });

  it("reads once and answers from the cache after", async () => {
    getSetting.mockResolvedValue("true");
    expect(await loadEarlierEdits()).toBe(true);
    expect(await loadEarlierEdits()).toBe(true);
    expect(getSetting).toHaveBeenCalledTimes(1);
    expect(getSetting).toHaveBeenCalledWith(EARLIER_EDITS_KEY);
  });

  it("answers off when the backend cannot be read", async () => {
    getSetting.mockRejectedValue(new Error("locked"));
    expect(await loadEarlierEdits()).toBe(false);
  });

  it("tells every surface when the writer turns it on, after the write lands", async () => {
    const seen = [];
    subscribe((v) => seen.push(v));
    await setEarlierEdits(true);
    expect(setSetting).toHaveBeenCalledWith(EARLIER_EDITS_KEY, "true");
    expect(earlierEditsAllowed()).toBe(true);
    expect(seen).toEqual([false, true]);
  });

  it("keeps the old answer when the write fails", async () => {
    setSetting.mockRejectedValueOnce(new Error("disk full"));
    await expect(setEarlierEdits(true)).rejects.toThrow();
    expect(earlierEditsAllowed()).toBe(false);
  });
});

describe("the setting crosses from the other device (claim 102)", () => {
  it("a sync pull re-reads it and every surface follows, with no restart", async () => {
    // The drafter of story S3 caught it: the flag read the setting once and
    // never again, so turning it on at the laptop left the phone's earlier
    // page read only until the app restarted.
    let pulled = null;
    followSyncPulls((name, fn) => { if (name === "sync-pulled") pulled = fn; });
    getSetting.mockResolvedValue("false");
    await loadEarlierEdits();
    const seen = [];
    subscribe((v) => seen.push(v));
    getSetting.mockResolvedValue("true"); // the other device turned it on
    pulled();
    await new Promise((r) => setTimeout(r, 0));
    expect(earlierEditsAllowed()).toBe(true);
    expect(seen.at(-1)).toBe(true);
  });
});
