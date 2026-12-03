import { describe, it, expect } from "vitest";
import { newerPullDecision } from "../newer-pull.js";

describe("newerPullDecision", () => {
  it("applies a pull this build cannot hold over a pending save, and keeps the local copy", () => {
    expect(newerPullDecision({ unreadable: true, guarded: false, pendingSave: true, current: "a", incoming: "b" }))
      .toEqual({ decision: "apply", keepLocal: true });
  });
  it("applies it when it compares the same once parsed", () => {
    expect(newerPullDecision({ unreadable: true, guarded: false, pendingSave: true, current: "a", incoming: "a" }))
      .toEqual({ decision: "apply", keepLocal: true });
  });
  it("applies it with nothing to keep when no save is pending", () => {
    expect(newerPullDecision({ unreadable: true, guarded: false, pendingSave: false, current: "a", incoming: "a" }))
      .toEqual({ decision: "apply", keepLocal: false });
  });
  // A readable pull over unsaved typing is put off for the save, as
  // pull-reload.js decided before: the save there carries every part.
  it("defers a readable pull for a pending save", () => {
    expect(newerPullDecision({ unreadable: false, guarded: false, pendingSave: true, current: "a", incoming: "b" }))
      .toEqual({ decision: "deferred", keepLocal: false });
  });
  // A guarded page refuses every save, so its pending timer holds nothing.
  it("does not defer on a guarded page, and the same copy is 'same'", () => {
    expect(newerPullDecision({ unreadable: false, guarded: true, pendingSave: true, current: "a", incoming: "b" }))
      .toEqual({ decision: "apply", keepLocal: false });
    expect(newerPullDecision({ unreadable: true, guarded: true, pendingSave: true, current: "a", incoming: "a" }))
      .toEqual({ decision: "same", keepLocal: false });
  });
});
