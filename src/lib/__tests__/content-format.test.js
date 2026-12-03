// The content-format check against the app's REAL schema, built from the
// list both shells edit with (buildEditingExtensions), as
// extensions/__tests__/block-state.test.js builds it. A stub schema would
// let the check agree with itself; this one has to agree with what TipTap
// will actually parse.
import { describe, it, expect, afterEach } from "vitest";
import { Editor, getSchema } from "@tiptap/core";
import { buildEditingExtensions, READONLY_EXTENSIONS, PIN_EDITOR_EXTENSIONS } from "../render/shared-extensions.js";
import { unreadableParts, canHold, readableCopy, CLOSED_VALUES, NEWER_VERSION_LINE } from "../content-format.js";
import { migrateDoc } from "../extensions/migrate-doc.js";
import { CHART_KINDS } from "../extensions/chart.js";
import { BLOCK_STATES } from "../block-state.js";

const schema = getSchema(buildEditingExtensions({ getPageId: () => "page-1" }));

const t = (text, marks) => ({ type: "text", text, ...(marks ? { marks } : {}) });
const para = (...c) => ({ type: "paragraph", ...(c.length ? { content: c.map((x) => (typeof x === "string" ? t(x) : x)) } : {}) });
const doc = (...nodes) => ({ type: "doc", content: nodes });
const li = (marker, text, extra = {}) => ({ type: "listItem", attrs: { marker, ...extra }, content: [para(text)] });

// A 0.8.x page with every block kind the app writes, every mark, and the
// inline nodes. Loaded through a real editor and read back, so the fixture is
// the shape the app SAVES (every declared attr, ids filled), not a
// hand-written approximation of it.
const EVERY_KIND = doc(
  { type: "heading", attrs: { level: 1 }, content: [t("the move")] },
  { type: "heading", attrs: { level: 2 }, content: [t("boxes")] },
  { type: "heading", attrs: { level: 3 }, content: [t("kitchen")] },
  para(
    t("pack "), t("the books", [{ type: "bold" }]), t(" "), t("last", [{ type: "italic" }]), t(" "),
    t("old", [{ type: "strike" }]), t(" "), t("ikea", [{ type: "underline" }]), t(" "), t("rm -rf", [{ type: "code" }]), t(" "),
    t("the lease", [{ type: "link", attrs: { href: "https://example.com/lease" } }]),
    { type: "hardBreak" },
    t("ask "), { type: "pageRef", attrs: { targetId: "page-9", labelSnapshot: "landlord" } },
    t(" and "), { type: "pinRef", attrs: { pinId: "pin-3", labelSnapshot: "deposit" } },
    t(" "), { type: "attachment", attrs: { kind: "file", blob_hash: "b1", filename: "lease.pdf", mime_type: "application/pdf", size_bytes: 1200 } },
    { type: "attachment", attrs: { kind: "image", blob_hash: "b2", filename: "hall.png", mime_type: "image/png", display: "block" } },
  ),
  { type: "list", content: [
    li("bullet", "towels"),
    { type: "listItem", attrs: { marker: "task", checked: true }, content: [para("book the van"), { type: "list", content: [li("task", "compare two quotes", { checked: false }), li("plain", "the cheaper one")] }] },
    li("ordered", "empty the fridge"),
  ] },
  { type: "blockquote", content: [para("leave it cleaner than you found it")] },
  { type: "codeBlock", attrs: { language: "sh" }, content: [t("rsync -a ~/notes /mnt/backup")] },
  { type: "horizontalRule" },
  { type: "table", content: [
    { type: "tableRow", content: [{ type: "tableHeader", content: [para("room")] }, { type: "tableHeader", content: [para("boxes")] }] },
    { type: "tableRow", content: [{ type: "tableCell", content: [para("kitchen")] }, { type: "tableCell", content: [para("6")] }] },
  ] },
  { type: "recipeBlock", content: [para("soup"), { type: "list", content: [li("bullet", "leek"), li("bullet", "potato")] }, para("simmer forty minutes")] },
  { type: "decisionBlock", attrs: { blockState: "superseded", blockStateAt: "2026-11-01" }, content: [
    { type: "list", content: [li("bullet", "rent a van"), li("bullet", "hire movers")] }, para("rent a van"), para("the movers were booked out"),
  ] },
  { type: "qaBlock", content: [{ type: "qaPair", content: [para("when do the keys go back?"), para("the 30th, before noon")] }] },
  ...CHART_KINDS.map((kind) => ({ type: "chart", attrs: { kind, source: null, width: 480 } })),
  { type: "dayMarker", attrs: { date: "2026-11-20", whatMatters: "the van" } },
  { type: "dateSeparator", attrs: { date: "2026-11-21", pageId: "page-1" } },
  para({ type: "localImage", attrs: { src: "asset://hall.png", alt: "hall", localPath: "/tmp/hall.png" } }),
);

const editors = [];
afterEach(() => { while (editors.length) editors.pop().destroy(); });

function savedShape(content) {
  const editor = new Editor({ element: document.createElement("div"), extensions: buildEditingExtensions({ getPageId: () => "page-1" }), content });
  editors.push(editor);
  return editor.getJSON();
}

function typesIn(json, out = new Set()) {
  if (json?.type) out.add(json.type);
  for (const c of json?.content || []) typesIn(c, out);
  return out;
}

describe("unreadableParts", () => {
  it("accepts a real 0.8.x page with every block kind, mark and inline node", () => {
    const page = savedShape(EVERY_KIND);
    // The fixture really is every kind: a node type the schema has and this
    // page lacks would be a kind the check was never shown accepting.
    const missing = Object.keys(schema.nodes).filter((n) => !typesIn(page).has(n));
    expect(missing).toEqual([]);
    expect(unreadableParts(page, schema)).toEqual([]);
    expect(canHold(page, schema)).toBe(true);
  });

  it("names an unknown node type, with its path", () => {
    const d = doc(para("a"), { type: "list", content: [{ type: "listItem", attrs: { marker: "bullet" }, content: [para("b"), { type: "sketch", attrs: { strokes: [] } }] }] });
    expect(unreadableParts(d, schema)).toEqual([{ path: "1.0.1", kind: "node", name: "sketch" }]);
    expect(canHold(d, schema)).toBe(false);
  });

  it("names an unknown mark", () => {
    const d = doc(para(t("bright", [{ type: "bold" }, { type: "highlight", attrs: { color: "yellow" } }])));
    expect(unreadableParts(d, schema)).toEqual([{ path: "0.0", kind: "mark", name: "highlight" }]);
  });

  it("names an unknown attr on a node and on a mark", () => {
    const d = doc(
      { type: "paragraph", attrs: { align: "center" }, content: [t("x")] },
      para(t("y", [{ type: "link", attrs: { href: "https://e.com", preview: true } }])),
    );
    expect(unreadableParts(d, schema)).toEqual([
      { path: "0", kind: "attr", name: "paragraph.align" },
      { path: "1.0", kind: "attr", name: "link.preview" },
    ]);
  });

  it("names a value outside every closed list", () => {
    const d = doc(
      { type: "chart", attrs: { kind: "sankey", source: { flows: [] } } },
      { type: "heading", attrs: { level: 4 }, content: [t("h4")] },
      { type: "list", content: [li("toggle", "fold me")] },
      { type: "paragraph", content: [{ type: "attachment", attrs: { kind: "audio" } }, { type: "attachment", attrs: { kind: "image", display: "float" } }] },
      { type: "decisionBlock", attrs: { blockState: "revisit" }, content: [{ type: "list", content: [li("bullet", "a")] }, para("a"), para("why")] },
    );
    expect(unreadableParts(d, schema).map((p) => [p.kind, p.name, p.value])).toEqual([
      ["value", "chart.kind", "sankey"],
      ["value", "heading.level", 4],
      ["value", "listItem.marker", "toggle"],
      ["value", "attachment.kind", "audio"],
      ["value", "attachment.display", "float"],
      ["value", "decisionBlock.blockState", "revisit"],
    ]);
  });

  it("reads its closed lists from the modules that own them", () => {
    expect(CLOSED_VALUES.chart.kind).toBe(CHART_KINDS);
    expect(CLOSED_VALUES.decisionBlock.blockState).toBe(BLOCK_STATES.decisionBlock);
    expect(CLOSED_VALUES.heading.level).toEqual([1, 2, 3]);
  });

  // A missing value is not a newer build's: the attr's default applies, and
  // a decision written before 0.8.2 has no blockState at all.
  it("accepts null and missing values for a closed attr", () => {
    const d = doc({ type: "decisionBlock", attrs: { blockState: null }, content: [{ type: "list", content: [li("bullet", "a")] }, para("a"), para("why")] }, { type: "chart", attrs: {} });
    expect(unreadableParts(d, schema)).toEqual([]);
  });

  it("judges a page in the old shapes after the load migrations, which make it ours", () => {
    const old = doc(
      { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [para("call the bank")] }] },
      { type: "bulletList", content: [{ type: "listItem", content: [para("milk")] }] },
      { type: "algorithmBlock", content: [para("bread"), { type: "orderedList", content: [{ type: "listItem", content: [para("knead")] }] }, para("bake")] },
    );
    // Raw, it is not ours: the check must run on what the editor loads.
    expect(canHold(old, schema)).toBe(false);
    expect(unreadableParts(migrateDoc(old), schema)).toEqual([]);
  });

  it("agrees with the read-only and pin editor schemas", () => {
    const page = savedShape(EVERY_KIND);
    expect(canHold(page, getSchema(READONLY_EXTENSIONS))).toBe(true);
    expect(canHold(page, getSchema(PIN_EDITOR_EXTENSIONS))).toBe(true);
  });
});

// FORWARD COMPAT WITH 1.1 (release/v0.9.0). 1.1 gives every list item and
// every question-and-answer pair a lasting blockId (7e64c333 there) and
// stores a task's or question's state as blockState / blockStateAt on the
// item or pair (block-kind.js, df4d496c there). Undeclared here, every 1.1
// page with a list was one this build opened read-only. Declared
// (extensions/item-attrs.js), such a page opens editable and keeps its ids
// and states through a load and a save; a state outside 1.1's table is
// still a newer build's.
const ONE_ONE_PAGE = doc(
  { type: "list", attrs: { blockId: "l1" }, content: [
    li("task", "book the van", { checked: false, blockId: "i1", blockState: "dropped", blockStateAt: "2026-11-29" }),
    li("task", "pack the books", { checked: true, blockId: "i2", blockState: null, blockStateAt: "2026-11-30" }),
    li("bullet", "towels", { blockId: "i3" }),
  ] },
  { type: "qaBlock", attrs: { blockId: "q1" }, content: [
    { type: "qaPair", attrs: { blockId: "p1", blockState: "answered", blockStateAt: "2026-11-30" }, content: [para("keys back by noon?"), para()] },
    { type: "qaPair", attrs: { blockId: "p2", blockState: "dropped", blockStateAt: "2026-11-28" }, content: [para("a second van?"), para()] },
    { type: "qaPair", attrs: { blockId: "p3" }, content: [para("which day?"), para("the 30th")] },
  ] },
);

describe("a 1.1 page with item ids and states", () => {
  it("is one this build holds", () => {
    expect(unreadableParts(ONE_ONE_PAGE, schema)).toEqual([]);
    expect(canHold(ONE_ONE_PAGE, getSchema(READONLY_EXTENSIONS))).toBe(true);
    expect(canHold(ONE_ONE_PAGE, getSchema(PIN_EDITOR_EXTENSIONS))).toBe(true);
  });

  it("keeps every item's and pair's id and state through a load and a save", () => {
    const saved = savedShape(ONE_ONE_PAGE);
    const items = saved.content[0].content.map((n) => [n.attrs.blockId, n.attrs.blockState, n.attrs.blockStateAt]);
    expect(items).toEqual([["i1", "dropped", "2026-11-29"], ["i2", null, "2026-11-30"], ["i3", null, null]]);
    const pairs = saved.content[1].content.map((n) => [n.attrs.blockId, n.attrs.blockState, n.attrs.blockStateAt]);
    expect(pairs).toEqual([["p1", "answered", "2026-11-30"], ["p2", "dropped", "2026-11-28"], ["p3", null, null]]);
    expect(canHold(saved, schema)).toBe(true);
  });

  it("takes 1.1's states from its table, and calls anything else a newer build's", () => {
    expect(CLOSED_VALUES.listItem.blockState).toEqual(["open", "done", "dropped"]);
    expect(CLOSED_VALUES.qaPair.blockState).toEqual(["open", "answered", "dropped"]);
    const d = doc(
      { type: "list", content: [li("task", "x", { blockState: "blocked" })] },
      { type: "qaBlock", content: [{ type: "qaPair", attrs: { blockState: "parked" }, content: [para("q"), para()] }] },
    );
    expect(unreadableParts(d, schema).map((p) => [p.kind, p.name, p.value])).toEqual([
      ["value", "listItem.blockState", "blocked"],
      ["value", "qaPair.blockState", "parked"],
    ]);
  });

  it("does not give this build's items ids of its own: that is 1.1's to do on load", () => {
    // 1.0 only carries what it is given. An id minted here would be one 1.1
    // never derived, and two devices would disagree on the same item.
    const saved = savedShape(doc({ type: "list", content: [li("bullet", "milk")] }));
    expect(saved.content[0].content[0].attrs.blockId).toBeNull();
  });
});

describe("readableCopy", () => {
  it("parses where the raw doc cannot, keeping the text of what it cannot name", () => {
    const d = doc(
      para("before"),
      { type: "sketch", content: [{ type: "stroke", content: [t("a loose")] }, para("note")] },
      para(t("mid "), { type: "mathInline", attrs: { tex: "x" }, content: [t("x²")] }, t(" end", [{ type: "highlight" }])),
      { type: "embed", attrs: { url: "https://e.com" } },
    );
    expect(() => schema.nodeFromJSON(d)).toThrow();
    const copy = readableCopy(d, schema);
    const node = schema.nodeFromJSON(copy);
    expect(node.textContent).toBe("beforea loose notemid x² end");
    expect(canHold(copy, schema)).toBe(true);
  });

  it("keeps a value outside a closed list, so the node can say it is a newer build's", () => {
    const d = doc({ type: "chart", attrs: { kind: "sankey", palette: "warm" } });
    expect(readableCopy(d, schema).content[0].attrs).toEqual({ kind: "sankey" });
  });
});

it("the line is the one the page and the pin modal show", () => {
  expect(NEWER_VERSION_LINE).toBe("made in a newer version — update to edit this page. nothing here is lost.");
});
