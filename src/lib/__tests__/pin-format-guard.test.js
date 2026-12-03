// Pins meet a newer build's content. A pin is a frozen copy of blocks, and
// carry-forward and inject put that copy on a page through the editor's
// parse, which drops unknown attrs and skips nodes it cannot name: a pin a
// newer build made would land lossy, or half. And the pin edit route writes
// the pin's source page, which this build must not do to a page it cannot
// hold. Against the real app schema (app-schema.js).
import { describe, it, expect, vi } from "vitest";
import { pinToNodes, buildCarryForwardNodes } from "../pin-carry-forward.js";
import { writePinEdit } from "../pin-edit-route.js";
import { appSchema, appCanHold } from "../app-schema.js";

const t = (text) => ({ type: "text", text });
const para = (text, attrs) => ({ type: "paragraph", ...(attrs ? { attrs } : {}), content: [t(text)] });
const doc = (...nodes) => ({ type: "doc", content: nodes });

const ours = { id: "a", object_type: "note", title: "", content: JSON.stringify(doc(para("keys back on the 30th"))) };
// Two blocks, one of which only a newer build knows: injecting the one this
// build can parse would be half the pin.
const newerNode = { id: "b", object_type: "board", title: "", content: JSON.stringify(doc(para("the route"), { type: "sketch", content: [para("an arrow")] })) };
const newerAttr = { id: "c", object_type: "note", title: "", content: JSON.stringify(doc({ type: "paragraph", attrs: { align: "center" }, content: [t("centred")] })) };
const newerValue = { id: "d", object_type: "board", title: "", content: JSON.stringify({ type: "chart", attrs: { kind: "sankey", source: {} } }) };
const oldShape = { id: "e", object_type: "board", title: "", content: JSON.stringify(doc({ type: "taskList", content: [{ type: "taskItem", attrs: { checked: false }, content: [para("call the bank")] }] })) };

describe("pinToNodes with the app schema", () => {
  it("puts nothing on the page for a pin this build cannot hold, never half of it", () => {
    for (const pin of [newerNode, newerAttr, newerValue]) {
      expect(pinToNodes(pin, { schema: appSchema() })).toEqual([]);
    }
  });

  it("still puts on a pin this build holds, and one in an old shape it migrates", () => {
    expect(pinToNodes(ours, { schema: appSchema() })).toHaveLength(1);
    expect(pinToNodes(oldShape, { schema: appSchema() })).toHaveLength(1);
  });

  it("carry-forward skips the newer pins whole and still carries the rest", () => {
    const nodes = buildCarryForwardNodes([ours, newerNode, newerAttr, newerValue], { schema: appSchema() });
    expect(nodes.map((n) => JSON.stringify(n))).toEqual([JSON.stringify(para("keys back on the 30th"))]);
  });
});

describe("writePinEdit and a source page a newer build made", () => {
  const pinned = para("ibis", { pinId: "p1" });
  const edited = { ...pinned, content: [t("ibis merlin")] };

  function deps(page) {
    return {
      loadPage: vi.fn(async () => JSON.stringify(page)),
      savePage: vi.fn(async () => {}),
      updateRow: vi.fn(async () => {}),
      canHoldPage: appCanHold,
    };
  }

  it("writes neither the page nor the row", async () => {
    const d = deps(doc(pinned, { type: "sketch", content: [para("an arrow")] }));
    const landed = await writePinEdit({ pin: { id: "p1", source_page_id: "q" }, liveNode: null, nodeFor: () => edited, rowContent: "x", rowTitle: null, deps: d });
    expect(landed).toBeNull();
    expect(d.savePage).not.toHaveBeenCalled();
    // The row is not written either: the page still holds the pin's node,
    // and its next save (by the build that can hold it) rewrites the row.
    expect(d.updateRow).not.toHaveBeenCalled();
  });

  it("the control: a page this build holds takes the edit", async () => {
    const d = deps(doc(pinned, para("the rest")));
    const landed = await writePinEdit({ pin: { id: "p1", source_page_id: "q" }, liveNode: null, nodeFor: () => edited, rowContent: "x", rowTitle: null, deps: d });
    expect(landed).toBe("source");
    expect(d.savePage).toHaveBeenCalledTimes(1);
  });
});
