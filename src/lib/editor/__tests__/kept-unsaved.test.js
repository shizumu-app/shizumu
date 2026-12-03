import { describe, it, expect } from "vitest";
import { keepUnsaved, readKeptUnsaved, keptKey, KEPT_MAX } from "../kept-unsaved.js";

function memory() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
}

describe("kept-unsaved", () => {
  it("keeps copies per page, oldest first", () => {
    const s = memory();
    keepUnsaved(s, { pageId: "p1", json: '{"type":"doc"}', text: "one", at: "t1" });
    keepUnsaved(s, { pageId: "p1", json: '{"type":"doc"}', text: "two", at: "t2" });
    keepUnsaved(s, { pageId: "p2", json: '{"type":"doc"}', text: "other", at: "t3" });
    expect(readKeptUnsaved(s, "p1").map((e) => e.text)).toEqual(["one", "two"]);
    expect(readKeptUnsaved(s, "p2")).toHaveLength(1);
  });
  it("holds at most KEPT_MAX, dropping the oldest", () => {
    const s = memory();
    for (let i = 0; i < KEPT_MAX + 3; i++) keepUnsaved(s, { pageId: "p", json: "{}", text: String(i) });
    const list = readKeptUnsaved(s, "p");
    expect(list).toHaveLength(KEPT_MAX);
    expect(list[0].text).toBe("3");
  });
  it("returns the entry even when storage throws, and never throws itself", () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(keepUnsaved(broken, { pageId: "p", json: "{}", text: "x" })).toEqual(expect.objectContaining({ text: "x" }));
    expect(readKeptUnsaved(broken, "p")).toEqual([]);
    expect(keepUnsaved(null, { pageId: "p", json: "{}", text: "x" })).toEqual(expect.objectContaining({ text: "x" }));
  });
  // Nothing to keep: no document was given, so there are no words to lose.
  it("keeps nothing without a document", () => {
    const s = memory();
    expect(keepUnsaved(s, { pageId: "p", json: "", text: "" })).toBeNull();
    expect(s.m.size).toBe(0);
  });
  it("reads garbage as none", () => {
    const s = memory();
    s.setItem(keptKey("p"), "not json");
    expect(readKeptUnsaved(s, "p")).toEqual([]);
  });
});
