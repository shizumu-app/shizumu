// The modal's retitle against the app's real schema: a stub would agree
// with itself, this has to agree with what the format guard checks.
import { describe, it, expect } from "vitest";
import { withHeadTitle, declaresAttr } from "../pin-title-attr.js";
import { appSchema, appCanHold } from "../app-schema.js";

const schema = appSchema();
const para = (text) => ({ type: "paragraph", attrs: { pinId: "P" }, content: [{ type: "text", text }] });
const list = () => ({
  type: "list",
  attrs: { pinId: "P" },
  content: [{ type: "listItem", attrs: { marker: "bullet" }, content: [{ type: "paragraph", content: [{ type: "text", text: "towels" }] }] }],
});

describe("withHeadTitle", () => {
  it("leaves a retitled paragraph pin's node alone: its title lives on the row", () => {
    // The bug: blockTitle went on the paragraph, the source write spliced
    // it into the page, and the page opened read-only on this same build.
    const out = withHeadTitle(para("ibis"), "birds", schema);
    expect(out.attrs.blockTitle).toBeUndefined();
    expect(appCanHold({ type: "doc", content: [out] })).toBe(true);
  });

  it("leaves a heading alone too", () => {
    const h = { type: "heading", attrs: { level: 2, pinId: "P" }, content: [{ type: "text", text: "move" }] };
    expect(withHeadTitle(h, "x", schema)).toBe(h);
  });

  it("titles a board, which declares the slot", () => {
    const out = withHeadTitle(list(), "packing", schema);
    expect(out.attrs.blockTitle).toBe("packing");
    expect(appCanHold({ type: "doc", content: [out] })).toBe(true);
  });

  it("titles the first block of a pin over several, and only when it can hold it", () => {
    const boardFirst = withHeadTitle({ type: "doc", content: [list(), para("after")] }, "packing", schema);
    expect(boardFirst.content[0].attrs.blockTitle).toBe("packing");
    expect(boardFirst.content[1].attrs.blockTitle).toBeUndefined();
    const paraFirst = { type: "doc", content: [para("first"), list()] };
    expect(withHeadTitle(paraFirst, "packing", schema)).toBe(paraFirst);
  });

  it("does not mutate what it is given", () => {
    const l = list();
    withHeadTitle(l, "packing", schema);
    expect(l.attrs.blockTitle).toBeUndefined();
  });
});

describe("declaresAttr", () => {
  it("reads global attributes folded into a type", () => {
    expect(declaresAttr(schema, "list", "blockTitle")).toBe(true);
    expect(declaresAttr(schema, "paragraph", "blockTitle")).toBe(false);
    expect(declaresAttr(schema, "horizontalRule", "pinId")).toBe(false);
    expect(declaresAttr(schema, "nope", "pinId")).toBe(false);
  });
});
