// Escape on an open pin keeps what was typed, as ×, a press outside and back
// do. Neither pin editor listened for it: the page's or memory's own handler
// did, and closed the pin with the edit in it (review of 1.1).
import { describe, it, expect, vi, afterEach } from "vitest";
import { tick } from "svelte";
import { render, cleanupAll } from "../../../lib/ui/test-helper.js";

const source = vi.hoisted(() => ({ page: null }));
vi.mock("../../../lib/api.js", () => ({
  resolvePinDivergence: vi.fn(() => Promise.resolve()),
  // As the command answers: the page beside its lines.
  getPage: vi.fn(() => Promise.resolve({ page: source.page, lines: [], session_markers: [] })),
  attachmentOpen: vi.fn(() => Promise.resolve()),
}));
import { resolvePinDivergence } from "../../../lib/api.js";
import PinArtifactModal from "../PinArtifactModal.svelte";
import PinNoteModal from "../PinNoteModal.svelte";

let outer = null;
afterEach(() => { cleanupAll(); if (outer) window.removeEventListener("keydown", outer); outer = null; vi.clearAllMocks(); });

const para = (text, attrs) => ({ type: "paragraph", ...(attrs ? { attrs } : {}), content: [{ type: "text", text }] });
function open(Modal, pin) {
  // The host's handler is on the window before the pin opens.
  const host = vi.fn();
  outer = (e) => { if (e.key === "Escape" && !e.defaultPrevented) host(); };
  window.addEventListener("keydown", outer);
  const onSave = vi.fn(), onClose = vi.fn();
  const r = render(Modal, {
    pin: { id: "p1", title: "the route", object_type: "board", source_page_id: "q", status: "open", created_at: "2026-11-20", updated_at: "2026-11-21", ...pin },
    samePage: false, scopeLabel: "trail", scopeVariant: "neutral", sourceLabel: "move", backlinks: [],
    formatRelativeDate: () => "today", onClose, onSave, onDelete: () => {}, onToggleAutoInsert: () => {},
    onInject: () => {}, onNavigateToSource: () => {},
  });
  return { ...r, onSave, onClose, host };
}
const board = { content: JSON.stringify({ type: "doc", content: [para("by the harbour")] }) };
const note = { object_type: "note", content: "by the harbour" };
const press = async (el, more = {}) => {
  const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...more });
  el.dispatchEvent(e);
  await tick(); await tick();
  return e;
};

describe("Escape on an open pin", () => {
  for (const [name, Modal, pin] of [["a block's", PinArtifactModal, board], ["a line's", PinNoteModal, note]]) {
    for (const where of ["in its title", "with the focus elsewhere"]) {
      it(`${name} edit is kept, ${where}, and the host leaves the key alone`, async () => {
        const { target, onSave, onClose, host } = open(Modal, pin);
        await tick();
        const title = target.ownerDocument.querySelector(".modal-title-input");
        title.value = "the long way round";
        title.dispatchEvent(new Event("input", { bubbles: true }));
        await press(where === "in its title" ? title : document.body);
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(onSave.mock.calls[0][1]).toBe("the long way round");
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(host).not.toHaveBeenCalled();
      });
    }
  }

  // The editor itself is in the way here: it marks every Escape as handled,
  // spent or not, so the real one has to be open, and the key has to carry its
  // number, for this to mean anything (found in the running app: a pinned
  // block could not be closed from its words). In a list or a quote, Escape
  // on a page leaves the block for a new line under it; a pin has no line
  // under it to go to.
  const words = [{ type: "text", text: "by the harbour" }];
  const line = { type: "paragraph", content: words };
  for (const [name, block] of [
    ["a line", line],
    ["a quote", { type: "blockquote", content: [line] }],
    ["a list", { type: "list", content: [{ type: "listItem", attrs: { marker: "bullet" }, content: [line] }] }],
  ]) {
    it(`${name}'s edit is kept with the caret in its words, and nothing is added`, async () => {
      const { target, onSave, onClose, host } = open(PinArtifactModal, { content: JSON.stringify(block) });
      await tick();
      const el = target.ownerDocument.querySelector(".ProseMirror");
      el.editor.commands.focus("end");
      el.editor.commands.insertContent(" wall");
      await press(el, { keyCode: 27 });
      await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(onSave).toHaveBeenCalledTimes(1);
      const saved = onSave.mock.calls[0][0];
      expect(saved.type).toBe(block.type);
      expect(JSON.stringify(saved)).toContain("by the harbour wall");
      expect(JSON.stringify(saved).match(/"paragraph"/g)).toHaveLength(1);
      expect(host).not.toHaveBeenCalled();
    });
  }

  it("one that ends a word being composed closes nothing", async () => {
    const { target, onClose } = open(PinNoteModal, note);
    await tick();
    await press(target.ownerDocument.querySelector(".modal-title-input"), { isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("update pin", () => {
  it("takes what its page says now, every block of it", async () => {
    source.page = { id: "q", content_json: JSON.stringify({ type: "doc", content: [para("by the hill", { pinId: "p1" }), para("then down", { pinId: "p1" })] }) };
    vi.stubGlobal("alert", vi.fn());
    for (const [Modal, pin] of [[PinArtifactModal, board], [PinNoteModal, note]]) {
      resolvePinDivergence.mockClear();
      const { target } = open(Modal, { ...pin, diverged: true });
      await tick();
      [...target.ownerDocument.querySelectorAll("button")].find((b) => b.textContent.trim() === "update pin").click();
      await vi.waitFor(() => expect(resolvePinDivergence).toHaveBeenCalled());
      const [, what, content] = resolvePinDivergence.mock.calls[0];
      expect(what).toBe("update");
      expect(content).toContain("by the hill");
      expect(content).toContain("then down");
      cleanupAll();
      window.removeEventListener("keydown", outer);
    }
    vi.unstubAllGlobals();
  });
});
