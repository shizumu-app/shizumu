// Found exporting from a laptop, 27 Dec: what was nested under a task was
// indented by the width of "- [ ] ", six. CommonMark measures from the
// marker alone ("- ", two), and four more than that is a block of code: any
// other app showed the nested items as code. The reader, which pasted
// markdown goes through, had the same six.
import { describe, it, expect } from "vitest";
import { serializePage } from "./markdown.js";
import { parsePage } from "./parse.js";

const P = (text) => ({ type: "paragraph", content: [{ type: "text", text }] });
const LI = (marker, text, kids, checked = false) => ({
  type: "listItem", attrs: { marker, checked },
  content: kids ? [P(text), { type: "list", content: kids }] : [P(text)],
});
const write = (...items) => serializePage({
  page: { id: "q", date: "2026-12-27", page_number: 1, created_at: "2026-12-27T09:00:00Z", updated_at: "2026-12-27T09:00:00Z",
    content_json: JSON.stringify({ type: "doc", content: [{ type: "list", content: items }] }) },
  pins: [],
});
/** The list as "marker text" lines, indented by depth. */
const outline = (md) => {
  const out = [];
  const walk = (list, depth) => (list.content || []).forEach((it) => {
    const [p, ...rest] = it.content;
    out.push(`${"  ".repeat(depth)}${it.attrs.marker}${it.attrs.checked ? "*" : ""} ${(p.content || []).map((n) => n.text).join("")}`);
    rest.filter((n) => n.type === "list").forEach((l) => walk(l, depth + 1));
  });
  const { doc } = parsePage(md);
  for (const n of doc.content) n.type === "list" ? walk(n, 0) : out.push(`${n.type}: ${(n.content || []).map((c) => c.text).join("")}`);
  return out;
};
const boat = [
  LI("task", "pack the boat", [LI("bullet", "ropes", [LI("ordered", "the long one"), LI("ordered", "the short one")]), LI("task", "lamp oil", null, true)]),
  LI("task", "ask the harbour master", null, true),
];
const BOAT = ["task pack the boat", "  bullet ropes", "    ordered the long one", "    ordered the short one", "  task* lamp oil", "task* ask the harbour master"];

describe("a list inside a task", () => {
  it("is written two in from the task, where every markdown reader looks for it", () => {
    const lines = write(...boat).split("\n");
    expect(lines).toContain("  - ropes");
    expect(lines).toContain("    1. the long one");
    expect(lines).toContain("  - [x] lamp oil");
  });

  it("reads back as it was", () => expect(outline(write(...boat))).toEqual(BOAT));

  it("reads back from a file an earlier version wrote, six in", () => {
    const old = "- [ ] pack the boat\n      \n      - ropes\n        \n        1. the long one\n        2. the short one\n      - [x] lamp oil\n- [x] ask the harbour master";
    expect(outline(old)).toEqual(BOAT);
  });
});

describe("a nested list pasted from another app", () => {
  const want = ["task pack the boat", "  task* lamp oil", "    bullet the blue can", "  task ropes", "task ask"];
  for (const [who, step] of [["two spaces", "  "], ["four spaces", "    "], ["tabs", "\t"]]) {
    it(`keeps its nesting, written with ${who}`, () => {
      expect(outline(`- [ ] pack the boat\n${step}- [x] lamp oil\n${step}${step}- the blue can\n${step}- [ ] ropes\n- [ ] ask`)).toEqual(want);
    });
  }
  it("keeps it across empty lines", () => {
    expect(outline("- [ ] pack the boat\n\n  - [x] lamp oil\n\n    - the blue can\n\n  - [ ] ropes\n- [ ] ask")).toEqual(want);
  });
  it("lets a paragraph after an empty line stay outside the list", () => {
    expect(outline("- ropes\n\nthe ferry left at six")).toEqual(["bullet ropes", "paragraph: the ferry left at six"]);
  });
});
