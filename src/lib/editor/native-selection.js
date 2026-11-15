// native-selection.js — does the editor take the platform's selection as it
// takes focus? (claim 8, the kitchen story's long press, 2026-11-14)
//
// A long press on a word of a page whose editor is not focused: Android
// selects the word first, then focuses the editor. ProseMirror ignores a
// selection made while it is not focused, and twenty milliseconds after it
// takes focus it writes its own stored selection back over the screen's
// when the two differ (prosemirror-view handlers.focus). The writer saw
// the word flash and the caret jump back to where it last was.
//
// So, as the editor takes focus: a selection on screen that spans text
// inside the editor is taken into the editor first. A caret (collapsed) is
// left alone: a tap's caret is ProseMirror's own business, and nothing here
// should move it. Pure: the caller reads the DOM and acts.

/**
 * @param {{ editable: boolean, collapsed: boolean, inside: boolean }} s
 *   editable: the editor takes typing; collapsed: the screen's selection is
 *   a caret (or there is none); inside: both of its ends are in the editor.
 * @returns {boolean} whether to take the screen's selection into the editor
 */
export function adoptsNativeSelection({ editable, collapsed, inside }) {
  return !!editable && !collapsed && !!inside;
}
