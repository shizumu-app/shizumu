// title-slot.js — shared title-editing helper for block NodeViews.
//
// bindTitleSlot() owns ALL title-slot editing behavior: input debouncing,
// the atomic commit-and-move on Enter, keyboard navigation, focus tracking,
// and pendingFocusPos consumption. It is intentionally free of DOM construction
// (the caller supplies the <input> element) and free of content-position logic
// (the caller supplies resolveContentPos so each block type can walk its own
// schema structure).
//
// Usage:
//   const titleApi = bindTitleSlot({ titleSlot, view, getPos, ext,
//     resolveContentPos, onTitleRender });
//   // then call titleApi.refresh(node) from update()
//   // and titleApi.consumePendingFocus() from mount
//   // and titleApi.destroy() from destroy()

import { TextSelection } from "@tiptap/pm/state";
import { moveBlockAtPos } from "./block-movement.js";

/** Ask the new block at `pos` to take the caret into its title once it is
 * drawn, remembering what is written in it: see `consumePendingFocus`. */
export function armTitleFocus(editor, pos) {
  const storage = editor.extensionStorage?.blockTitle ?? editor.storage?.blockTitle;
  if (!storage) return;
  storage.pendingFocusPos = pos;
  storage.pendingFocusText = editor.state.doc.nodeAt(pos)?.textContent ?? "";
}

/**
 * bindTitleSlot(opts) — attach title-editing behavior to a <input> title slot.
 *
 * @param {object}   opts
 * @param {HTMLInputElement} opts.titleSlot       - the <input> element
 * @param {object}   opts.view                    - ProseMirror EditorView
 * @param {Function} opts.getPos                  - () => number | undefined
 * @param {object}   opts.ext                     - Tiptap extension (for ext.storage.pendingFocusPos)
 * @param {Function} opts.resolveContentPos       - (node, pos) => number  (-1 if none)
 * @param {Function} opts.onTitleRender           - (titleString) => void
 *
 * @returns {{ enterEditMode, consumePendingFocus, destroy, refresh }}
 */
export function bindTitleSlot({
  titleSlot,
  view,
  getPos,
  ext,
  resolveContentPos,
  onTitleRender,
}) {
  let commitTimer = null;
  let editing = false;

  // ---------------------------------------------------------------------------
  // refresh (was renderTitle) — reflect PM attr onto DOM when not editing.
  // ---------------------------------------------------------------------------
  const refresh = (node) => {
    // Only overwrite when not actively editing — otherwise we'd clobber
    // the user's in-flight typing on every transaction.
    if (!editing) onTitleRender(node.attrs?.blockTitle || "");
  };

  // ---------------------------------------------------------------------------
  // dispatchTitle — write the current input value into PM as a node attribute.
  // Debounced 120 ms from the input event; also called eagerly on blur and
  // ArrowDown.
  // ---------------------------------------------------------------------------
  // A closed page is closed for the title too.
  //
  // The slot is an <input> this NodeView renders as chrome OUTSIDE the
  // contenteditable (see the note further down), so TipTap's
  // `editable: !readonly` never reaches it: on a read-only page the field
  // still took focus, still accepted keystrokes, and still dispatched
  // setNodeAttribute into a document the app says is frozen. Renaming
  // every board on a page you cannot type into is not a smaller version
  // of editing it.
  //
  // Guarded at the WRITE rather than only at the affordance, because the
  // affordance is not the only route: focus can arrive by tab, by a
  // restored caret, or from any host that reveals the slot without asking
  // whether the page is open. `view.editable` is the same flag
  // setEditable() writes, so this cannot drift from the editor's own
  // answer the way a second readonly prop would.
  const mayWriteTitle = () => view?.editable !== false;

  const dispatchTitle = (value) => {
    if (!mayWriteTitle()) return;
    if (typeof getPos !== "function") return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    const trimmed = (value || "").trim();
    const next = trimmed.length > 0 ? trimmed : null;
    const cur = view.state.doc.nodeAt(pos);
    if (!cur || cur.attrs.blockTitle === next) return;
    try {
      const tr = view.state.tr.setNodeAttribute(pos, "blockTitle", next);
      // Mark this transaction so our own update() doesn't re-render the
      // slot text (which would reset the caret position mid-typing).
      tr.setMeta("addToHistory", true);
      view.dispatch(tr);
    } catch {}
  };

  // ---------------------------------------------------------------------------
  // enterEditMode / exitEditMode
  // ---------------------------------------------------------------------------
  const enterEditMode = (focusEnd = true, stillWanted = () => true) => {
    editing = true;
    // Input is always editable — no contentEditable toggling.
    requestAnimationFrame(() => {
      if (!stillWanted()) { editing = false; return; }
      try {
        titleSlot.focus();
        if (focusEnd) {
          const end = titleSlot.value.length;
          titleSlot.setSelectionRange(end, end);
        } else {
          titleSlot.setSelectionRange(0, 0);
        }
      } catch {}
    });
  };

  const exitEditMode = () => {
    editing = false;
  };

  // Hook for the BlockTitle plugin's ArrowUp handler. Re-uses the same
  // edit-entry path as a programmatic mousedown so `editing` flag stays in sync.
  titleSlot.__enterEdit = () => enterEditMode(true);

  // ---------------------------------------------------------------------------
  // moveCursorToContent — ArrowDown path (its own transaction, separate from
  // Enter's atomic commit-and-move). Uses the injected resolveContentPos so
  // block types with non-standard content positions (e.g. codeBlock at pos+1)
  // get correct behavior — mirrors the path Enter already uses.
  // ---------------------------------------------------------------------------
  const moveCursorToContent = () => {
    if (typeof getPos !== "function") return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    try {
      const node = view.state.doc.nodeAt(pos);
      if (!node || node.content.size === 0) {
        view.focus();
        return;
      }
      const contentPos = resolveContentPos(node, pos);
      if (contentPos < 0) { view.focus(); return; }
      const $pos = view.state.doc.resolve(contentPos);
      const tr = view.state.tr.setSelection(TextSelection.near($pos, 1));
      view.dispatch(tr);
      view.focus();
    } catch {
      try { view.focus(); } catch {}
    }
  };

  // ---------------------------------------------------------------------------
  // moveCursorBeforeBlock — ArrowUp path. Mirror of moveCursorToContent but
  // biased BACKWARD: lands the caret at the end of the textblock immediately
  // before the block, so ↑ from the title escapes the block upward. Board
  // types always have a paragraph above them (slash-commands' ensureLeading-
  // Paragraph); the pos<=0 guard covers the degenerate first-node case.
  // ---------------------------------------------------------------------------
  const moveCursorBeforeBlock = () => {
    if (typeof getPos !== "function") return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    try {
      if (pos <= 0) {
        // This block IS the first node in the document, so there is
        // nothing above to move into — make somewhere. This is the whole
        // reason the slash commands no longer park an empty paragraph
        // above every board they create: that line existed only so the
        // top of the page stayed reachable, and it showed up as a stray
        // blank line above the first block on every new page. Creating it
        // here means it appears when the user actually asks to go up, and
        // never otherwise. See editor/slash-insert-target.js's
        // needsLeadingParagraph for which block types rely on this.
        const para = view.state.schema.nodes.paragraph;
        if (!para) { view.focus(); return; }
        let tr = view.state.tr.insert(0, para.create());
        tr = tr.setSelection(TextSelection.near(tr.doc.resolve(1), 1));
        view.dispatch(tr);
        view.focus();
        return;
      }
      const $before = view.state.doc.resolve(pos);
      const tr = view.state.tr.setSelection(TextSelection.near($before, -1));
      view.dispatch(tr);
      view.focus();
    } catch {
      try { view.focus(); } catch {}
    }
  };

  // ---------------------------------------------------------------------------
  // commitTitleAndEnterBoard — ATOMIC Enter path.
  //
  // Builds ONE transaction: optionally setNodeAttribute(pos,"blockTitle",next)
  // THEN setSelection(TextSelection.near(resolve(contentPos))), dispatched once,
  // then view.focus(). This single-transaction atomicity prevents the focus
  // bounce the code explicitly fights (see the webkit2gtk comments in block-title.js).
  // The only thing that varies per block type is WHERE the cursor lands —
  // that's resolveContentPos(node, pos).
  // ---------------------------------------------------------------------------
  const commitTitleAndEnterBoard = (value) => {
    if (!mayWriteTitle()) return;
    if (typeof getPos !== "function") return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    try {
      let tr = view.state.tr;
      const trimmed = (value || "").trim();
      const next = trimmed.length > 0 ? trimmed : null;
      const cur = view.state.doc.nodeAt(pos);
      if (cur && cur.attrs.blockTitle !== next) {
        tr = tr.setNodeAttribute(pos, "blockTitle", next);
      }
      // Apply the attribute change to a temporary doc so the descendants
      // walk sees the latest state for finding the first textblock.
      const boardNode = (tr.docChanged ? tr.doc.nodeAt(pos) : cur);
      if (boardNode && boardNode.content.size > 0) {
        const contentPos = resolveContentPos(boardNode, pos);
        if (contentPos >= 0) {
          const $pos = (tr.docChanged ? tr.doc : view.state.doc).resolve(contentPos);
          tr = tr.setSelection(TextSelection.near($pos, 1));
        }
      }
      if (tr.docChanged || tr.selectionSet) {
        view.dispatch(tr);
      }
      view.focus();
    } catch {
      try { view.focus(); } catch {}
    }
  };

  // ---------------------------------------------------------------------------
  // Event listeners
  // ---------------------------------------------------------------------------

  // stopPropagation keeps the click from reaching .ProseMirror — without it,
  // PM would observe the click and move the caret into the editor body.
  const onMousedown = (e) => {
    e.stopPropagation();
    editing = true;
  };
  const onFocus = () => {
    editing = true;
  };
  const onClick = (e) => {
    e.stopPropagation();
  };

  const onInput = () => {
    if (commitTimer) clearTimeout(commitTimer);
    commitTimer = setTimeout(() => {
      commitTimer = null;
      dispatchTitle(titleSlot.value || "");
    }, 120);
  };

  // ---------------------------------------------------------------------------
  // moveBlockFromTitle — Alt+Arrow reorders the whole block, from the title.
  //
  // Alt+Arrow moves a block from anywhere inside it, via BlockMovement's
  // keymap. It did nothing from the title, and could not: the title is an
  // <input> this NodeView renders as chrome outside the contenteditable,
  // and stopEvent() below keeps ProseMirror away from it deliberately — so
  // PM's keymap never sees these keys. The title is also where reordering
  // is most natural to reach for, because the title is how the user
  // identifies the block they want to move.
  //
  // Addressed by position rather than by selection: with focus in the
  // input, the PM selection is wherever it was last left, so moveUnit()
  // would move some other block. See block-movement.js.
  //
  // The move destroys and rebuilds this NodeView, taking the focused input
  // with it, so focus is restored onto the REPLACEMENT slot at the block's
  // new position — otherwise one press would drop the user out of the
  // title and the second press would go nowhere.
  // ---------------------------------------------------------------------------
  const moveBlockFromTitle = (direction) => {
    if (typeof getPos !== "function") return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    // Commit any in-flight title text first: the move re-serializes the
    // node, and an uncommitted debounce would be lost with the old NodeView.
    if (commitTimer) { clearTimeout(commitTimer); commitTimer = null; }
    dispatchTitle(titleSlot.value || "");
    let newPos = null;
    try {
      newPos = moveBlockAtPos(view.state, view.dispatch, getPos(), direction);
    } catch { newPos = null; }
    if (newPos === null) return; // already at that end — keep focus, do nothing.
    const caret = titleSlot.selectionStart;
    requestAnimationFrame(() => {
      try {
        const dom = view.nodeDOM(newPos);
        const slot = dom && dom.querySelector
          ? dom.querySelector(":scope > .board-title-slot")
          : null;
        const target = slot || titleSlot;
        target.focus();
        const at = typeof caret === "number" ? caret : (target.value || "").length;
        target.setSelectionRange(at, at);
      } catch {}
    });
  };

  const onKeydown = (e) => {
    // Checked before the plain-arrow branches below, which would otherwise
    // swallow Alt+Arrow as a navigate-out-of-the-title.
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      moveBlockFromTitle(e.key === "ArrowUp" ? "up" : "down");
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (commitTimer) { clearTimeout(commitTimer); commitTimer = null; }
      const value = titleSlot.value || "";
      exitEditMode();
      commitTitleAndEnterBoard(value);
    } else if (e.key === "Escape") {
      e.preventDefault();
      titleSlot.blur();
    } else if (e.key === "ArrowDown") {
      // Mirror of the plugin's ArrowUp-from-first-item: navigate forward
      // into the board's first textblock without committing or clearing
      // any in-flight title text. Commit happens on blur.
      e.preventDefault();
      if (commitTimer) { clearTimeout(commitTimer); commitTimer = null; }
      dispatchTitle(titleSlot.value || "");
      exitEditMode();
      moveCursorToContent();
    } else if (e.key === "ArrowUp") {
      // Reciprocal of ArrowDown: leave the title UPWARD, landing the caret
      // at the end of the textblock immediately before the block. Without
      // this the caret is trapped in the title slot. Commit happens on blur.
      e.preventDefault();
      if (commitTimer) { clearTimeout(commitTimer); commitTimer = null; }
      dispatchTitle(titleSlot.value || "");
      exitEditMode();
      moveCursorBeforeBlock();
    } else if (e.key === "Backspace") {
      // Empty title + Backspace = no-op. Backspace only ever deletes
      // characters; nothing to delete here. To leave the title slot, the
      // user presses Esc / Tab / ArrowDown. To remove an empty board, they
      // select it and use Delete (or a slash command, future work).
      // Filled title gets default character-delete behavior.
      if ((titleSlot.value || "").length === 0) {
        e.preventDefault();
      }
    }
  };

  const onBlur = () => {
    if (commitTimer) { clearTimeout(commitTimer); commitTimer = null; }
    dispatchTitle(titleSlot.value || "");
    exitEditMode();
  };

  titleSlot.addEventListener("mousedown", onMousedown);
  titleSlot.addEventListener("focus", onFocus);
  titleSlot.addEventListener("click", onClick);
  titleSlot.addEventListener("input", onInput);
  titleSlot.addEventListener("keydown", onKeydown);
  titleSlot.addEventListener("blur", onBlur);

  // ---------------------------------------------------------------------------
  // consumePendingFocus — enter edit mode if storage.pendingFocusPos matches
  // this node's position. The one-frame retry handles the race where the
  // NodeView mounts before the slash command's transaction commits pendingFocusPos.
  // ---------------------------------------------------------------------------
  // getPos() THROWS, and this runs from a requestAnimationFrame.
  //
  // ProseMirror resolves the NodeView's position when asked, so a view whose
  // node has gone — or has not landed yet — makes it call doc.resolve(-1)
  // and raise `RangeError: Position -1 out of range`. Out of a rAF callback
  // there is nothing above it to catch that: it reaches the page as an
  // uncaught exception. Caught twice on a device by the drive harness while
  // tapping around a table, which is a NodeView that mounts its own title
  // slot (table-shell-view.js) and so reaches this on every mount.
  //
  // A position we cannot read is not a position that matches, so bailing is
  // the same answer the comparison below would give — the difference is
  // only whether it is reached by returning or by throwing.
  const posOrNull = () => {
    if (typeof getPos !== "function") return null;
    try {
      const at = getPos();
      return typeof at === "number" ? at : null;
    } catch {
      return null;
    }
  };

  // The title comes some frames after the block. Someone who began to write
  // in between keeps the caret, or their word would be cut in two. Asked in
  // the frame that takes the caret, not the one before it: letters land
  // between the two.
  const takeCaret = () => {
    const before = ext.storage.pendingFocusText;
    enterEditMode(true, () => {
      const at = posOrNull();
      return typeof before !== "string" || at === null || view.state.doc.nodeAt(at)?.textContent === before;
    });
  };

  const consumePendingFocus = () => {
    if (!ext?.storage) return;
    const wantedPos = ext.storage.pendingFocusPos;
    const myPos = posOrNull();
    if (typeof wantedPos === "number" && typeof myPos === "number" && wantedPos === myPos) {
      ext.storage.pendingFocusPos = null;
      requestAnimationFrame(() => {
        takeCaret();
      });
      return;
    }
    // First check missed (likely race: NodeView mounted before slash command's
    // tr committed). Retry once on the next frame.
    requestAnimationFrame(() => {
      if (!ext?.storage) return;
      const retryWanted = ext.storage.pendingFocusPos;
      const retryMine = posOrNull();
      if (typeof retryWanted === "number" && typeof retryMine === "number" && retryWanted === retryMine) {
        ext.storage.pendingFocusPos = null;
        takeCaret();
      }
    });
  };

  // ---------------------------------------------------------------------------
  // destroy — clear the commit timer (event listeners are on a DOM element that
  // is discarded by PM, so they do not need explicit removal).
  // ---------------------------------------------------------------------------
  const destroy = () => {
    if (commitTimer) clearTimeout(commitTimer);
  };

  return { enterEditMode, consumePendingFocus, destroy, refresh };
}
