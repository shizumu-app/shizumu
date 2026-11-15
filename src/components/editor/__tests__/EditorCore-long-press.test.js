// src/components/editor/__tests__/EditorCore-long-press.test.js
// A long press on a word of a page whose editor is not focused selects
// that word (claim 8, the kitchen story's known red since 2026-11-10).
// Android makes the word selection before the editor takes focus, so
// ProseMirror ignores it, and its focus handler then writes its own old
// caret over it twenty milliseconds later (prosemirror-view handlers.focus).
import { describe, it, expect, vi, afterEach } from "vitest";
import { tick } from "svelte";
import { render, cleanupAll } from "../../../lib/ui/test-helper.js";

vi.mock("../../../lib/api.js", () => ({
  savePageContent: vi.fn(() => Promise.resolve()), saveTrailContent: vi.fn(() => Promise.resolve()),
  createPin: vi.fn(() => Promise.resolve({ id: "pin-1" })), getPins: vi.fn(() => Promise.resolve([])),
  attachmentAddBytes: vi.fn(() => Promise.resolve({})), updatePinContent: vi.fn(() => Promise.resolve()),
  updatePinStatus: vi.fn(() => Promise.resolve()), getSetting: vi.fn(() => Promise.resolve(null)), setSetting: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../../lib/yjs/feature-flag.js", () => ({ isYjsEnabled: vi.fn(() => Promise.resolve(false)) }));
vi.mock("../../../lib/render/shared-extensions.js", async () => {
  const { Document } = await import("@tiptap/extension-document");
  const { Paragraph } = await import("@tiptap/extension-paragraph");
  const { Text } = await import("@tiptap/extension-text");
  return { READONLY_EXTENSIONS: [], buildEditingExtensions: () => [Document, Paragraph, Text] };
});

import EditorCore from "../EditorCore.svelte";

afterEach(() => cleanupAll());
const settle = async () => { for (let i = 0; i < 3; i++) { await Promise.resolve(); await tick(); } };

describe("a long press on an unfocused editor", () => {
  it("keeps the word the long press selected, not the editor's old caret", async () => {
    const onEditor = vi.fn();
    render(EditorCore, { pageId: "p1", initialContent: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "the kettle is on" }] }] }, onEditor });
    await settle();
    const editor = onEditor.mock.calls.at(-1)[0];
    const dom = editor.view.dom;
    // The editor's old caret at the start, then not focused.
    editor.commands.setTextSelection(1);
    dom.blur();
    // The long press: the platform selects "kettle" while the editor is not
    // focused, then the editor takes focus.
    const text = dom.querySelector("p").firstChild;
    const range = document.createRange();
    range.setStart(text, 4); range.setEnd(text, 10);
    const sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(range);
    dom.focus();
    await new Promise((r) => setTimeout(r, 60));
    const { from, to } = editor.state.selection;
    expect(editor.state.doc.textBetween(from, to)).toBe("kettle");
    expect(window.getSelection().toString()).toBe("kettle");
  });
});
