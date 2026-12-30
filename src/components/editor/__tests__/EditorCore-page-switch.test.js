// The words on the screen belong to the page they were typed on, whatever
// page is being opened. While a page was being left (its save still on the
// way) every save was sent under the new page's name, and a file still being
// stored landed on whichever page was open when it was done (1.0.4).
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanupAll } from "../../../lib/ui/test-helper.js";
import { reactiveProps } from "./reactive-props.svelte.js";

const h = vi.hoisted(() => ({ saves: [], hold: null, store: null, pin: null }));
vi.mock("../../../lib/api.js", async (orig) => ({
  ...(await orig()),
  savePageContent: vi.fn((id, json) => {
    h.saves.push([id, json]);
    const wait = h.hold; h.hold = null;
    return wait ?? Promise.resolve(null);
  }),
  attachmentAddBytes: vi.fn(() => h.store),
  attachmentAdd: vi.fn(() => h.store),
  getPins: vi.fn(() => Promise.resolve([])),
  createPin: vi.fn(() => h.pin),
  getBlockRefsInto: vi.fn(() => Promise.resolve([])),
  getEndedStands: vi.fn(() => Promise.resolve([])),
  getSetting: vi.fn(() => Promise.resolve(null)),
  setSetting: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../../lib/yjs/feature-flag.js", () => ({ isYjsEnabled: vi.fn(() => Promise.resolve(false)) }));
import EditorCore from "../EditorCore.svelte";
import { createPin } from "../../../lib/api.js";

const para = (t) => ({ type: "paragraph", content: [{ type: "text", text: t }] });
const page = (...content) => ({ type: "doc", content });
const held = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };

beforeEach(() => { h.saves.length = 0; h.hold = null; h.store = null; h.pin = null; createPin.mockClear(); });
afterEach(cleanupAll);

const shown = (editor, text) => !!editor?.state.doc.textContent.includes(text);
async function mount(extra = {}) {
  const onEditor = vi.fn(), onNotice = vi.fn();
  const props = reactiveProps({ pageId: "A", initialContent: page(para("the old page")), onEditor, onNotice, ...extra });
  const r = render(EditorCore, props);
  await vi.waitFor(() => expect(shown(onEditor.mock.calls.at(-1)?.[0], "the old page")).toBe(true));
  await new Promise((r) => setTimeout(r, 50));
  return { core: r.instance, props, onNotice, editor: onEditor.mock.calls.at(-1)[0] };
}
const open = (props, id, text, more = {}) => { Object.assign(props, more); props.initialContent = page(para(text)); props.pageId = id; };

describe("leaving a page while its save is on the way", () => {
  it("words typed meanwhile are stored on the page they were typed on", async () => {
    const { core, props, editor } = await mount();
    editor.commands.insertContentAt(1, "one ");
    const slow = held(); h.hold = slow.p;
    open(props, "B", "the new page");
    await vi.waitFor(() => expect(h.saves.length).toBe(1));
    editor.commands.insertContentAt(1, "two ");
    const saved = core.flushSave();
    slow.open(null);
    await saved;
    await vi.waitFor(() => expect(shown(editor, "the new page")).toBe(true));
    await new Promise((r) => setTimeout(r, 1200));
    for (const [id, json] of h.saves) expect(id, json).toBe(json.includes("the old page") ? "A" : "B");
    expect(h.saves.filter(([id]) => id === "A").at(-1)[1]).toContain("two one the old page");
  });

  it("and those typed with no other save asked for", async () => {
    const { core, props, editor } = await mount();
    editor.commands.insertContentAt(1, "one ");
    const slow = held(); h.hold = slow.p;
    open(props, "B", "the new page");
    await vi.waitFor(() => expect(h.saves.length).toBe(1));
    editor.commands.insertContentAt(1, "two ");
    slow.open(null);
    await vi.waitFor(() => expect(shown(editor, "the new page")).toBe(true));
    expect(h.saves.filter(([id]) => id === "A").at(-1)[1]).toContain("two one the old page");
  });
});

// Waiting for every last word kept the old page open for as long as somebody
// typed: with + and a sentence at once, the sentence went on the page being
// left (found in the running app, 1.0.4).
describe("somebody who does not stop typing", () => {
  const leaveTyping = async () => {
    const { props, editor } = await mount();
    editor.commands.insertContentAt(1, "one ");
    const first = held(), second = held();
    h.hold = first.p;
    open(props, "B", "the new page");
    await vi.waitFor(() => expect(h.saves.length).toBe(1));
    h.hold = second.p;
    editor.commands.insertContentAt(1, "two ");
    first.open(null);
    return { editor, second };
  };

  it("gets the new page without waiting for the words of the meantime, which are sent", async () => {
    const { editor } = await leaveTyping();
    await vi.waitFor(() => expect(shown(editor, "the new page")).toBe(true));
    expect(h.saves.at(-1)[0]).toBe("A");
    expect(h.saves.at(-1)[1]).toContain("two one the old page");
  });

  it("and they are sent again when that fails", async () => {
    const { editor, second } = await leaveTyping();
    await vi.waitFor(() => expect(shown(editor, "the new page")).toBe(true));
    const sent = h.saves.length;
    second.open(Promise.reject(new Error("the disk is busy")));
    await vi.waitFor(() => expect(h.saves.slice(sent).some(([id, json]) => id === "A" && json.includes("two one the old page"))).toBe(true), { timeout: 4000 });
  });
});

describe("words waiting to be sent again", () => {
  it("never go over what was written since, back on that page", async () => {
    const { core, props, editor } = await mount();
    editor.commands.insertContentAt(1, "one ");
    const first = held(), second = held();
    h.hold = first.p;
    open(props, "B", "the new page");
    await vi.waitFor(() => expect(h.saves.length).toBe(1));
    h.hold = second.p;
    editor.commands.insertContentAt(1, "two ");
    first.open(null);
    await vi.waitFor(() => expect(shown(editor, "the new page")).toBe(true));
    second.open(Promise.reject(new Error("the disk is busy")));
    open(props, "A", "one the old page");
    await vi.waitFor(() => expect(shown(editor, "one the old page")).toBe(true));
    editor.commands.insertContentAt(1, "three ");
    await core.flushSave();
    await new Promise((r) => setTimeout(r, 2300));
    expect(h.saves.filter(([id]) => id === "A").at(-1)[1]).toContain("three one the old page");
  });
});

describe("a pin made as the page is left", () => {
  const ask = { title: "the old page", category: "note", content: "the old page", nodePositions: [0] };
  it("belongs to the page its words are on", async () => {
    const { core, props, editor } = await mount();
    editor.commands.insertContentAt(1, "one ");
    const slow = held(); h.hold = slow.p; h.pin = Promise.resolve(null);
    open(props, "B", "the new page");
    await vi.waitFor(() => expect(h.saves.length).toBe(1));
    const made = core.confirmPin(ask);
    expect(createPin.mock.calls[0][1]).toBe("A");
    slow.open(null);
    await made;
  });

  it("does not mark a line of the next one", async () => {
    const { core, props, editor } = await mount();
    const slow = held(); h.pin = slow.p;
    const made = core.confirmPin(ask);
    open(props, "B", "the new page");
    await vi.waitFor(() => expect(shown(editor, "the new page")).toBe(true));
    slow.open({ id: "p1" });
    expect(await made).toEqual({ id: "p1" });
    expect(JSON.stringify(editor.getJSON())).not.toContain("p1");
  });
});

describe("a file still being stored when the page is left", () => {
  const att = { blob_hash: "h1", filename: "harbour.png", mime_type: "image/png", size_bytes: 3, sync: false, created_at: "" };
  const file = () => Object.assign(new File(["abc"], "harbour.png", { type: "image/png" }), { arrayBuffer: async () => new ArrayBuffer(3) });
  for (const [what, put] of [
    ["a pasted picture", (core) => core.insertImageFile(file())],
    ["a file opened by path", (core) => core.attachFromPath("/home/x/harbour.png")],
  ]) {
    it(`${what} is not put on the next page, and it is said`, async () => {
      const { core, props, editor, onNotice } = await mount();
      const slow = held(); h.store = slow.p;
      const done = put(core);
      open(props, "B", "an earlier page", { readonly: true });
      await vi.waitFor(() => expect(shown(editor, "an earlier page")).toBe(true));
      slow.open(att);
      await done;
      expect(JSON.stringify(editor.getJSON())).not.toContain("harbour.png");
      expect(onNotice.mock.calls.flat().join(" ")).toContain("harbour.png");
    });
  }

  it("the same page still open takes it", async () => {
    const { core, editor } = await mount();
    h.store = Promise.resolve(att);
    await core.insertImageFile(file());
    expect(JSON.stringify(editor.getJSON())).toContain("harbour.png");
  });
});
