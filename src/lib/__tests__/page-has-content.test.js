// "Is anything written on this page?", asked of a page as it is stored. The
// same rule as everywhere (has-writing.js), so a page holding only a chart or
// a pointer is not taken for an empty one.
import { describe, it, expect } from "vitest";
import { contentJsonHasRealContent } from "../utils.js";

const doc = (...content) => JSON.stringify({ type: "doc", content });
describe("contentJsonHasRealContent", () => {
  it.each([
    ["words", { type: "paragraph", content: [{ type: "text", text: "the ferry" }] }],
    ["a chart", { type: "chart", attrs: { source: "flowchart TD" } }],
    ["a pointer", { type: "paragraph", content: [{ type: "pinRef", attrs: { pinId: "x" } }] }],
  ])("%s: yes", (_what, node) => expect(contentJsonHasRealContent(doc(node))).toBe(true));
  it.each([
    ["nothing stored", null],
    ["a day marker, an empty line and spaces", doc({ type: "dayMarker" }, { type: "paragraph" }, { type: "paragraph", content: [{ type: "text", text: "  " }] })],
  ])("%s: no", (_what, stored) => expect(contentJsonHasRealContent(stored)).toBe(false));
});
