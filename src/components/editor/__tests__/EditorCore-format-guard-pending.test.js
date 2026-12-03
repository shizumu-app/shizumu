// Two ways a newer build's copy was still written over by this one, after
// the format guard (EditorCore-format-guard.test.js) shipped:
//
// 1. A pull this build cannot hold, arriving inside the save's one second.
//    The editor answered "deferred", the host called flushPendingSave, the
//    page was not guarded yet, and the save wrote this build's copy over the
//    newer stored one. Page blobs are last-write-wins, so the newer device's
//    blocks were gone on both. The same when the pull differs only in an
//    attr this build cannot name: it compared "same" and the pending timer
//    saved over it.
//
// 2. A continuous page with yjs_state. The editor binds the Y fragment, not
//    content_json, and the guard judged only content_json; y-tiptap deletes
//    the Y items whose node the schema lacks, and that deletion syncs.
//
// The REAL extension list, as in the guard's own test.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { tick } from "svelte";
import * as Y from "yjs";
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

import { savePageContent, saveTrailContent } from "../../../lib/api.js";
import { readKeptUnsaved } from "../../../lib/editor/kept-unsaved.js";
import { XML_FRAGMENT_KEY } from "../../../lib/yjs/page-doc.js";
import EditorCore from "../EditorCore.svelte";

afterEach(() => { cleanupAll(); vi.useRealTimers(); });
beforeEach(() => {
  vi.clearAllMocks();
  isYjsEnabled.mockResolvedValue(false);
  try { localStorage.clear(); } catch {}
});

const t = (text) => ({ type: "text", text });
const para = (text) => ({ type: "paragraph", content: [t(text)] });
const doc = (...nodes) => ({ type: "doc", content: nodes });

const NEWER = doc(
  para("an ordinary page"),
  { type: "sketch", attrs: { strokes: 3 }, content: [para("a drawn arrow")] },
);
const OURS = doc(para("an ordinary page"));

async function settle() {
  for (let i = 0; i < 4; i++) { await Promise.resolve(); await tick(); }
}

async function mountCore(extra = {}) {
  const onEditor = vi.fn();
  const onFormatGuard = vi.fn();
  const props = reactiveProps({ pageId: "p1", initialContent: JSON.stringify(OURS), onEditor, onFormatGuard, ...extra });
  const r = render(EditorCore, props);
  await settle();
  await settle();
  return { ...r, props, onFormatGuard, editor: () => onEditor.mock.calls.at(-1)?.[0] };
}

function wrote() {
  return savePageContent.mock.calls.length + saveTrailContent.mock.calls.length;
}

/** What the host does with each answer (Page.svelte followStoredPage,
 *  ShellApp.svelte refreshOpenPage): "deferred" means save now, then read
 *  the stored copy again. */
async function hostPull(instance, stored) {
  const answer = instance.reloadFromContent(JSON.stringify(stored));
  if (answer === "deferred") {
    await instance.flushPendingSave();
    instance.reloadFromContent(JSON.stringify(stored));
  }
  return answer;
}

describe("EditorCore — a newer build's pull while a save is pending", () => {
  it("wins over the pending save: shown read-only, and this build's copy is never written", async () => {
    vi.useFakeTimers();
    const { instance, editor, onFormatGuard } = await mountCore();
    await vi.advanceTimersByTimeAsync(3000);
    editor().commands.insertContentAt(editor().state.doc.content.size - 1, " and a line typed here");
    // Inside the save's one second: the save is pending.
    expect(wrote()).toBe(0);

    const answer = await hostPull(instance, NEWER);
    await vi.advanceTimersByTimeAsync(5000);

    expect(wrote()).toBe(0);
    expect(answer).toBe("apply");
    expect(editor().isEditable).toBe(false);
    expect(editor().state.doc.textContent).toContain("a drawn arrow");
    expect(onFormatGuard).toHaveBeenLastCalledWith(expect.objectContaining({ pageId: "p1", guarded: true }));
  });

  it("keeps the typing it could not save, where it can be found again", async () => {
    vi.useFakeTimers();
    const { instance, editor, onFormatGuard } = await mountCore();
    await vi.advanceTimersByTimeAsync(3000);
    editor().commands.insertContentAt(editor().state.doc.content.size - 1, " and a line typed here");

    await hostPull(instance, NEWER);

    const kept = readKeptUnsaved(localStorage, "p1");
    expect(kept).toHaveLength(1);
    expect(kept[0].text).toContain("and a line typed here");
    expect(JSON.parse(kept[0].json).type).toBe("doc");
    expect(instance.keptUnsaved()).toEqual(kept);
    expect(onFormatGuard).toHaveBeenLastCalledWith(expect.objectContaining({ kept: expect.objectContaining({ text: expect.stringContaining("and a line typed here") }) }));
  });

  it("wins when it differs only in an attr this build cannot name", async () => {
    vi.useFakeTimers();
    const { instance, editor } = await mountCore();
    await vi.advanceTimersByTimeAsync(3000);
    // The writer's words, not saved yet, and a pull that holds the same
    // words plus an attr this build drops: parsed, the two compare "same",
    // and the pending timer then saved this build's copy over the newer one.
    editor().commands.insertContentAt(editor().state.doc.content.size - 1, " X");
    const withAttr = doc({ type: "paragraph", attrs: { align: "center" }, content: [t("an ordinary page X")] });

    await hostPull(instance, withAttr);
    await vi.advanceTimersByTimeAsync(5000);

    expect(wrote()).toBe(0);
    expect(editor().isEditable).toBe(false);
  });

  it("still defers a readable pull for the pending save, as before", async () => {
    vi.useFakeTimers();
    const { instance, editor } = await mountCore();
    await vi.advanceTimersByTimeAsync(3000);
    editor().commands.insertContentAt(editor().state.doc.content.size - 1, " typed");
    expect(instance.reloadFromContent(JSON.stringify(doc(para("from the other device"))))).toBe("deferred");
    expect(readKeptUnsaved(localStorage, "p1")).toEqual([]);
  });
});

/** A continuous page's yjs_state as the newer build left it: a block this
 *  build knows, and one it has never heard of. */
function newerYjsState() {
  const ydoc = new Y.Doc();
  const frag = ydoc.get(XML_FRAGMENT_KEY, Y.XmlFragment);
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText("an ordinary page")]);
  const sketch = new Y.XmlElement("sketch");
  sketch.setAttribute("strokes", 3);
  const inner = new Y.XmlElement("paragraph");
  inner.insert(0, [new Y.XmlText("a drawn arrow")]);
  sketch.insert(0, [inner]);
  frag.insert(0, [p, sketch]);
  return Y.encodeStateAsUpdateV2(ydoc);
}

describe("EditorCore — a continuous page whose Y state a newer build wrote", () => {
  it("is not bound to Yjs, opens read-only with the Y copy's text, and writes nothing", async () => {
    isYjsEnabled.mockResolvedValue(true);
    vi.useFakeTimers();
    // content_json readable, yjs_state newer: what a merge can leave.
    const { editor, onFormatGuard } = await mountCore({
      trailMode: "continuous", initialYjsState: newerYjsState(),
    });
    const ed = editor();
    expect(ed).toBeTruthy();
    expect(ed.extensionManager.extensions.some((e) => e.name === "collaboration")).toBe(false);
    expect(ed.isEditable).toBe(false);
    expect(ed.state.doc.textContent).toContain("a drawn arrow");
    expect(onFormatGuard).toHaveBeenLastCalledWith(expect.objectContaining({
      pageId: "p1", guarded: true, parts: [expect.objectContaining({ kind: "node", name: "sketch" })],
    }));
    ed.commands.insertContentAt(1, "x");
    await vi.advanceTimersByTimeAsync(3000);
    expect(wrote()).toBe(0);
  });

  it("keeps the guard over a pull of a readable content_json, and over a page switch back", async () => {
    isYjsEnabled.mockResolvedValue(true);
    vi.useFakeTimers();
    const { editor, instance, props } = await mountCore({
      trailMode: "continuous", initialYjsState: newerYjsState(),
    });
    expect(instance.reloadFromContent(JSON.stringify(doc(para("an older copy"))))).toBe("same");
    expect(editor().isEditable).toBe(false);
    expect(editor().state.doc.textContent).toContain("a drawn arrow");

    props.initialContent = JSON.stringify(doc(para("another page")));
    props.pageId = "p2";
    await settle();
    expect(editor().isEditable).toBe(true);
    props.initialContent = JSON.stringify(OURS);
    props.pageId = "p1";
    await settle();
    expect(editor().isEditable).toBe(false);
    editor().commands.insertContentAt(1, "x");
    await vi.advanceTimersByTimeAsync(3000);
    expect(savePageContent.mock.calls.filter((c) => c[0] === "p1")).toHaveLength(0);
  });

  it("still binds a Y state this build can hold", async () => {
    isYjsEnabled.mockResolvedValue(true);
    const ydoc = new Y.Doc();
    const p = new Y.XmlElement("paragraph");
    p.insert(0, [new Y.XmlText("an ordinary page")]);
    ydoc.get(XML_FRAGMENT_KEY, Y.XmlFragment).insert(0, [p]);
    const { editor, onFormatGuard } = await mountCore({
      trailMode: "continuous", initialYjsState: Y.encodeStateAsUpdateV2(ydoc),
    });
    expect(editor().extensionManager.extensions.some((e) => e.name === "collaboration")).toBe(true);
    expect(editor().isEditable).toBe(true);
    expect(onFormatGuard).toHaveBeenLastCalledWith({ pageId: "p1", guarded: false, parts: [] });
  });
});
