import { describe, it, expect } from "vitest";
import { pageBeingOpened } from "./page-being-opened.js";

describe("the page the sweep spares", () => {
  it("is the memory row's page, or the page a desktop action just made", () => {
    expect(pageBeingOpened({ page_id: "p1", date: "2026-11-23", page_number: 3 })).toBe("p1");
    // S125.144: --new-page with memory open hands Page the new page itself.
    expect(pageBeingOpened({ id: "p9", date: "2026-11-23", page_number: 9 })).toBe("p9");
  });
  it("is none on a plain launch, which the sweep is for", () => {
    // null is right: with nothing being opened, every blank page is fair game, as before.
    expect(pageBeingOpened(null)).toBe(null);
    expect(pageBeingOpened({ date: "2026-11-23" })).toBe(null);
  });
});
