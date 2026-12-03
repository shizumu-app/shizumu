// The line a page shows when a newer build's copy arrived over the writer's
// unsaved typing (EditorCore keeps it, kept-unsaved.js; onFormatGuard hands
// it on as `kept`). Without the line the typing was kept and nobody knew.
import { describe, it, expect } from "vitest";
import { heldKept, keptOffer, keptDoc, KEPT_LINE, KEPT_CHOICE } from "../kept-offer.js";
import { appCanHold } from "../app-schema.js";

const doc = (...content) => ({ type: "doc", content });
const para = (text, attrs) => ({ type: "paragraph", ...(attrs ? { attrs } : {}), content: [{ type: "text", text }] });
const kept = (d = doc(para("the ibis came back")), at = "2026-11-30T09:00:00.000Z") => ({ pageId: "p1", at, text: "the ibis came back", json: JSON.stringify(d) });
const report = (over = {}) => ({ pageId: "p1", guarded: true, parts: ["node:future"], ...over });

describe("heldKept", () => {
  it("holds a report's kept copy", () => {
    const k = kept();
    expect(heldKept(null, report({ kept: k }))).toEqual({ pageId: "p1", kept: k });
  });

  it("keeps holding it over a later report for the same page that carries none", () => {
    // A second pull is judged again and reports without `kept`; the typing
    // is still kept, so the line must not go quiet.
    const held = heldKept(null, report({ kept: kept() }));
    expect(heldKept(held, report())).toBe(held);
  });

  it("lets go on a report for another page", () => {
    // Not an empty offer by mistake: the page on screen changed, and its
    // own report is the only one that can speak for it.
    const held = heldKept(null, report({ kept: kept() }));
    expect(heldKept(held, report({ pageId: "p2" }))).toBe(null);
  });
});

describe("keptOffer", () => {
  it("says the typing is kept and offers a new page today with it", () => {
    const held = heldKept(null, report({ kept: kept() }));
    const offer = keptOffer(held, "p1");
    expect(offer.kind).toBe("kept");
    expect(offer.text).toBe(KEPT_LINE);
    expect(offer.choices).toEqual([KEPT_CHOICE]);
    expect(offer.doc).toEqual(doc(para("the ibis came back")));
  });

  it("is said in the page's voice: lowercase, a period, no exclamation", () => {
    expect(KEPT_LINE).toBe(KEPT_LINE.toLowerCase());
    expect(KEPT_LINE.endsWith(".")).toBe(true);
    expect(KEPT_LINE).not.toMatch(/!/);
    expect(KEPT_CHOICE.label).toBe(KEPT_CHOICE.label.toLowerCase());
  });

  it("is only for the page it was kept on", () => {
    const held = heldKept(null, report({ kept: kept() }));
    expect(keptOffer(held, "p2")).toBe(null);
  });

  it("stands down once that copy has been put on a new page", () => {
    // Taken is the copy's own `at`: a second keep on the same page is a
    // new copy and is offered again.
    const held = heldKept(null, report({ kept: kept() }));
    expect(keptOffer(held, "p1", { taken: "2026-11-30T09:00:00.000Z" })).toBe(null);
    const again = heldKept(held, report({ kept: kept(undefined, "2026-11-30T09:05:00.000Z") }));
    expect(keptOffer(again, "p1", { taken: "2026-11-30T09:00:00.000Z" })).not.toBe(null);
  });

  it("offers nothing when no copy is held", () => {
    // Nothing was typed over: the page has nothing extra to say.
    expect(keptOffer(null, "p1")).toBe(null);
  });
});

describe("keptDoc", () => {
  it("drops pin ids: the pin points at the page it came from, not at the copy", () => {
    const d = keptDoc(kept(doc(para("kept", { pinId: "P1", blockId: "b1" }), para("plain"))));
    expect(d.content[0].attrs).toEqual({ blockId: "b1" });
    expect(d.content[1]).toEqual(para("plain"));
    expect(appCanHold(d)).toBe(true);
  });

  it("finds pin ids at any depth", () => {
    const nested = doc({ type: "blockquote", attrs: { pinId: "P1" }, content: [para("q", { pinId: "P2" })] });
    const d = keptDoc(kept(nested));
    expect(JSON.stringify(d)).not.toMatch(/pinId/);
  });

  it("is null for a copy that does not parse or holds no blocks", () => {
    // Nothing a new page could carry: offering it would make an empty page.
    expect(keptDoc({ json: "{not json" })).toBe(null);
    expect(keptDoc({ json: JSON.stringify(doc()) })).toBe(null);
    expect(keptDoc(null)).toBe(null);
  });
});
