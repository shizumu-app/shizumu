// A page made by a newer build, opened by this one. The REAL extension list
// (no stub schema): the failure this guards is TipTap's own, which on an
// unknown node type replaces the whole document with an empty one and lets
// the next save write the blank page. With the guard the page opens
// read-only, shows what it can, is never bound to Yjs, and nothing — blur,
// a pin, a checkbox, a pending page ref, the debounce, a flush, leaving the
// page — writes it.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { tick } from "svelte";
import { render, cleanupAll } from "../../../lib/ui/test-helper.js";
import { reactiveProps } from "./reactive-props.svelte.js";

vi.mock("../../../lib/api.js", () => ({
  savePageContent: vi.fn(() => Promise.resolve()),
  saveTrailContent: vi.fn(() => Promise.resolve()),
  createPin: vi.fn(() => Promise.resolve({ id: "pin-new" })),
  getPins: vi.fn(() => Promise.resolve([])),
  attachmentAddBytes: vi.fn(() => Promise.resolve({})),
  attachmentAdd: vi.fn(() => Promise.resolve({})),
  updatePinContent: vi.fn(() => Promise.resolve()),
  updatePinStatus: vi.fn(() => Promise.resolve()),
  getSetting: vi.fn(() => Promise.resolve(null)),
  setSetting: vi.fn(() => Promise.resolve()),
  getLineages: vi.fn(() => Promise.resolve([])),
}));
const isYjsEnabled = vi.fn(() => Promise.resolve(false));
vi.mock("../../../lib/yjs/feature-flag.js", () => ({ isYjsEnabled: (...a) => isYjsEnabled(...a) }));

import { savePageContent, saveTrailContent, createPin } from "../../../lib/api.js";
import EditorCore from "../EditorCore.svelte";

afterEach(() => { cleanupAll(); vi.useRealTimers(); });
beforeEach(() => { vi.clearAllMocks(); isYjsEnabled.mockResolvedValue(false); });

const t = (text) => ({ type: "text", text });
const para = (text) => ({ type: "paragraph", content: [t(text)] });
const doc = (...nodes) => ({ type: "doc", content: nodes });

// What 0.9.0 might write: a node type this build has never heard of, beside
// blocks it knows — a task to tick, an empty heading for blur's prune, and a
// pending page ref for linkPendingPageRef to fill.
const NEWER = doc(
  para("the plan stays"),
  { type: "sketch", attrs: { strokes: 3 }, content: [para("a drawn arrow")] },
  { type: "list", content: [{ type: "listItem", attrs: { marker: "task", checked: false }, content: [para("call the bank")] }] },
  { type: "heading", attrs: { level: 2 } },
  { type: "paragraph", content: [t("see "), { type: "pageRef", attrs: { targetId: "", labelSnapshot: "landlord" } }] },
);
const OURS = doc(para("an ordinary page"));

async function settle() {
  for (let i = 0; i < 4; i++) { await Promise.resolve(); await tick(); }
}

async function mountCore(extra = {}) {
  const onEditor = vi.fn();
  const onFormatGuard = vi.fn();
  const props = reactiveProps({ pageId: "p1", initialContent: JSON.stringify(NEWER), onEditor, onFormatGuard, ...extra });
  const r = render(EditorCore, props);
  await settle();
  await settle();
  return { ...r, props, onFormatGuard, editor: () => onEditor.mock.calls.at(-1)?.[0] };
}

function wrote() {
  return savePageContent.mock.calls.length + saveTrailContent.mock.calls.length;
}

describe("EditorCore — a page made by a newer build", () => {
  it("opens read-only with the text it can show, and tells the host why", async () => {
    const { editor, onFormatGuard } = await mountCore();
    const ed = editor();
    expect(ed.isEditable).toBe(false);
    // Not the empty page TipTap falls back to: the text is still there.
    expect(ed.state.doc.textContent).toContain("the plan stays");
    expect(ed.state.doc.textContent).toContain("a drawn arrow");
    expect(onFormatGuard).toHaveBeenLastCalledWith({ pageId: "p1", guarded: true, parts: [{ path: "1", kind: "node", name: "sketch" }] });
  });

  it("stays read-only when the host says the page is writable", async () => {
    const { editor, props } = await mountCore({ readonly: true });
    props.readonly = false;
    await settle();
    expect(editor().isEditable).toBe(false);
  });

  it("writes nothing: not on blur, a pin, a checkbox, a page ref, the debounce, a flush or leaving the page", async () => {
    vi.useFakeTimers();
    const { editor, instance, props } = await mountCore();
    const ed = editor();

    ed.view.dom.dispatchEvent(new FocusEvent("blur"));
    await instance.confirmPin({ title: "", category: "note", content: "the plan stays", nodePositions: [0] });
    const box = ed.view.dom.querySelector('input[type="checkbox"]');
    expect(box).toBeTruthy();
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    await instance.linkPendingPageRef("landlord", "p9");
    ed.commands.insertContentAt(1, "typed anyway ");
    await vi.advanceTimersByTimeAsync(3000);
    await instance.flushSave();

    props.initialContent = JSON.stringify(OURS);
    props.pageId = "p2";
    await settle();
    await vi.advanceTimersByTimeAsync(3000);

    expect(createPin).not.toHaveBeenCalled();
    expect(wrote()).toBe(0);
  });

  it("is never bound to Yjs on a continuous trail, and writes no Y state", async () => {
    isYjsEnabled.mockResolvedValue(true);
    vi.useFakeTimers();
    const { editor } = await mountCore({ trailMode: "continuous", isTrailMode: true, trailLineageId: "L1" });
    const ed = editor();
    expect(ed).toBeTruthy();
    expect(ed.extensionManager.extensions.some((e) => e.name === "collaboration")).toBe(false);
    expect(ed.state.doc.textContent).toContain("the plan stays");
    ed.commands.insertContentAt(1, "x");
    await vi.advanceTimersByTimeAsync(3000);
    expect(wrote()).toBe(0);
  });

  it("guards a page switched to, and lifts the guard on a page it can hold", async () => {
    vi.useFakeTimers();
    const { editor, props, onFormatGuard } = await mountCore({ initialContent: JSON.stringify(OURS) });
    expect(editor().isEditable).toBe(true);

    props.initialContent = JSON.stringify(NEWER);
    props.pageId = "p2";
    await settle();
    expect(editor().isEditable).toBe(false);
    expect(editor().state.doc.textContent).toContain("a drawn arrow");
    expect(onFormatGuard).toHaveBeenLastCalledWith(expect.objectContaining({ pageId: "p2", guarded: true }));
    editor().commands.insertContentAt(1, "x");
    await vi.advanceTimersByTimeAsync(3000);
    expect(wrote()).toBe(0);

    props.initialContent = JSON.stringify(OURS);
    props.pageId = "p3";
    await settle();
    expect(editor().isEditable).toBe(true);
    expect(onFormatGuard).toHaveBeenLastCalledWith({ pageId: "p3", guarded: false, parts: [] });
    editor().commands.insertContentAt(1, "y");
    await vi.advanceTimersByTimeAsync(3000);
    expect(savePageContent).toHaveBeenCalledTimes(1);
    expect(savePageContent.mock.calls[0][0]).toBe("p3");
  });

  it("guards a sync pull that brings a newer build's copy, and lifts on a readable one", async () => {
    vi.useFakeTimers();
    const { editor, instance, onFormatGuard } = await mountCore({ initialContent: JSON.stringify(OURS) });
    await vi.advanceTimersByTimeAsync(3000);

    expect(instance.reloadFromContent(JSON.stringify(NEWER))).toBe("apply");
    expect(editor().isEditable).toBe(false);
    expect(editor().state.doc.textContent).toContain("a drawn arrow");
    expect(onFormatGuard).toHaveBeenLastCalledWith(expect.objectContaining({ guarded: true }));
    editor().commands.insertContentAt(1, "x");
    await vi.advanceTimersByTimeAsync(3000);
    expect(wrote()).toBe(0);

    instance.reloadFromContent(JSON.stringify(doc(para("fixed on the other device"))));
    expect(editor().isEditable).toBe(true);
    expect(editor().state.doc.textContent).toBe("fixed on the other device");
  });

  it("keeps a page in the old shapes editable, with its content, on a page switch", async () => {
    const { editor, props, onFormatGuard } = await mountCore({ initialContent: JSON.stringify(OURS) });
    props.initialContent = JSON.stringify(doc({ type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [para("call the bank")] }] }));
    props.pageId = "p2";
    await settle();
    expect(editor().isEditable).toBe(true);
    expect(editor().state.doc.textContent).toBe("call the bank");
    expect(onFormatGuard).toHaveBeenLastCalledWith({ pageId: "p2", guarded: false, parts: [] });
  });
});

describe("EditorCore — appendNodesToDoc and a newer build's node", () => {
  it("does not land a node it cannot hold, and still lands the rest", async () => {
    const { instance, editor } = await mountCore({ initialContent: JSON.stringify(OURS) });
    const landed = instance.appendNodesToDoc([
      para("carried forward"),
      // parses, minus the attr: a lossy copy, so not put on the page
      { type: "paragraph", attrs: { align: "center" }, content: [t("centred")] },
    ]);
    expect(landed).toBe(1);
    expect(editor().state.doc.textContent).not.toContain("centred");
  });

  // Nothing lands on a guarded page: its saves are refused, so anything
  // put on it would look kept and be gone on the next open.
  it("lands nothing on a guarded page", async () => {
    const { instance } = await mountCore();
    expect(instance.appendNodesToDoc([para("carried forward")])).toBe(0);
  });
});

describe("EditorCore — the same newer pull twice", () => {
  it("is applied once: the second is the same copy", async () => {
    vi.useFakeTimers();
    const { instance } = await mountCore({ initialContent: JSON.stringify(OURS) });
    await vi.advanceTimersByTimeAsync(3000);
    expect(instance.reloadFromContent(JSON.stringify(NEWER))).toBe("apply");
    // Past any save the load scheduled (refused, the page is guarded), so
    // the second pull meets no pending save and the compare alone decides.
    await vi.advanceTimersByTimeAsync(3000);
    expect(instance.reloadFromContent(JSON.stringify(NEWER))).toBe("same");
  });

  // Differs only in an attr this build drops: parsed, the two compare
  // equal, so without the raw check the old copy stayed open and editable.
  it("applies a pull that differs only in an attr this build cannot name", async () => {
    vi.useFakeTimers();
    const { instance, editor } = await mountCore({ initialContent: JSON.stringify(OURS) });
    await vi.advanceTimersByTimeAsync(3000);
    const withAttr = doc({ type: "paragraph", attrs: { align: "center" }, content: [t("an ordinary page")] });
    expect(instance.reloadFromContent(JSON.stringify(withAttr))).toBe("apply");
    expect(editor().isEditable).toBe(false);
  });
});
