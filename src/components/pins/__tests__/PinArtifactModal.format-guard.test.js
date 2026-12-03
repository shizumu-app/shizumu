// The desktop pin editor, opened on a pin a newer build made. Its editor
// would parse the pin through this build's schema — TipTap empties a doc
// with an unknown node, prosemirror drops unknown attrs — and its save
// writes the result to the pin's page and row. So it opens read-only, says
// why, and closing it saves nothing.
import { describe, it, expect, vi, afterEach } from "vitest";
import { tick } from "svelte";
import { render, cleanupAll } from "../../../lib/ui/test-helper.js";

vi.mock("../../../lib/api.js", () => ({
  resolvePinDivergence: vi.fn(() => Promise.resolve()),
  getPage: vi.fn(() => Promise.resolve(null)),
  attachmentOpen: vi.fn(() => Promise.resolve()),
}));

import PinArtifactModal from "../PinArtifactModal.svelte";

afterEach(() => { cleanupAll(); });

const t = (text) => ({ type: "text", text });
const para = (text) => ({ type: "paragraph", content: [t(text)] });
const doc = (...nodes) => JSON.stringify({ type: "doc", content: nodes });

function open(content) {
  const onSave = vi.fn();
  const onClose = vi.fn();
  const r = render(PinArtifactModal, {
    pin: { id: "p1", title: "the route", content, object_type: "board", source_page_id: "q", status: "open", created_at: "2026-11-20", updated_at: "2026-11-21" },
    samePage: false, scopeLabel: "trail", scopeVariant: "neutral", sourceLabel: "move", backlinks: [],
    formatRelativeDate: () => "today", onClose, onSave, onDelete: () => {}, onToggleAutoInsert: () => {},
    onInject: () => {}, onNavigateToSource: () => {},
  });
  return { ...r, onSave, onClose };
}

describe("PinArtifactModal — a pin made by a newer version", () => {
  it("opens read-only with the line, and closing saves nothing", async () => {
    const { target, onSave, onClose } = open(doc(para("the route"), { type: "sketch", content: [para("an arrow")] }));
    await tick();
    const line = target.ownerDocument.querySelector(".modal-format-line");
    expect(line?.textContent).toBe("made in a newer version — update to edit this page. nothing here is lost.");
    const pm = target.ownerDocument.querySelector(".modal-editor .ProseMirror");
    expect(pm.getAttribute("contenteditable")).toBe("false");
    expect(pm.textContent).toContain("an arrow");
    expect(target.ownerDocument.querySelector(".modal-title-input").readOnly).toBe(true);
    target.ownerDocument.querySelector(".modal-x").click();
    await tick();
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    const buttons = [...target.ownerDocument.querySelectorAll(".modal-actions button")].map((b) => b.textContent.trim());
    expect(buttons).not.toContain("inject here");
  });

  it("the control: a pin this build holds opens for editing, with no line", async () => {
    const { target } = open(doc(para("the route")));
    await tick();
    expect(target.ownerDocument.querySelector(".modal-format-line")).toBe(null);
    expect(target.ownerDocument.querySelector(".modal-editor .ProseMirror").getAttribute("contenteditable")).toBe("true");
  });
});
