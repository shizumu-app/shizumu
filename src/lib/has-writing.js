// IS SOMETHING WRITTEN HERE? One rule for every place that asks.
//
// Several places asked "is this line empty?" of its text alone, so a line
// holding only a pointer, a date or a file read as empty: a question it
// answered stayed open, and Return or Backspace took it away. What the
// writer puts in a line counts, words or not; spaces and line breaks do not.
// src-tauri/src/block_index.rs has_writing is the same rule for the index.

/** What a line can hold besides words. Named, not "any leaf": in JSON an
 *  empty paragraph is a node with no content too. */
export const WRITTEN_ATOMS = Object.freeze([
  "blockRef", "pageRef", "pinRef", "dateChip", "timeStamp", "attachment", "localImage", "chart",
]);

/**
 * @param {any} node a ProseMirror node, or its JSON
 * @returns {boolean}
 */
export function hasWriting(node) {
  if (!node) return false;
  const type = typeof node.type === "string" ? node.type : node.type?.name;
  if (type === "text") return (node.text || "").trim() !== "";
  if (WRITTEN_ATOMS.includes(type)) return true;
  const children = Array.isArray(node.content) ? node.content : node.content?.content;
  return Array.isArray(children) && children.some(hasWriting);
}
