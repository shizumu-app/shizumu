import { describe, it, expect } from "vitest";
import { canvasMark, formatGuardedOn } from "../canvas-mark.js";
import { NEWER_VERSION_LINE } from "../content-format.js";

const readonlyEarlier = { kind: "readonly", text: "an earlier day — read only.", choices: [{ id: "today", label: "write today" }, { id: "allow", label: "edit earlier pages" }] };

describe("canvasMark", () => {
  it("is the earlier-day mark, unchanged, on a page this build can hold", () => {
    expect(canvasMark({ earlier: readonlyEarlier, guarded: false })).toBe(readonlyEarlier);
    // No mark on today's page: nothing to say, so nothing is drawn.
    expect(canvasMark({ earlier: null, guarded: false })).toBe(null);
  });

  it("says the newer-version line on today's page, with no way on", () => {
    expect(canvasMark({ earlier: null, guarded: true })).toEqual({ kind: "newer-version", text: NEWER_VERSION_LINE, choices: [] });
  });

  it("drops edit earlier pages on an earlier page a newer build made, and keeps write today", () => {
    expect(canvasMark({ earlier: readonlyEarlier, guarded: true }).choices).toEqual([{ id: "today", label: "write today" }]);
  });
});

describe("formatGuardedOn", () => {
  it("is the report for the page on screen only", () => {
    expect(formatGuardedOn({ pageId: "a", guarded: true }, "a")).toBe(true);
    expect(formatGuardedOn({ pageId: "a", guarded: true }, "b")).toBe(false);
    expect(formatGuardedOn({ pageId: "a", guarded: false }, "a")).toBe(false);
    expect(formatGuardedOn(null, "a")).toBe(false);
  });
});
