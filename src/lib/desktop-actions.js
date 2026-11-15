// desktop-actions.js — what the app does with a launch's action (0.8.3,
// stories desktop-one-instance, desktop-shizumu-links, desktop-file-drop).
//
// The Rust side (src-tauri/src/cli.rs) turns flags and shizumu:// links
// into actions and queues them; App.svelte drains the queue and asks this
// module what each one means for the page. Pure, so the mapping has tests
// (CLAUDE.md's first rule): which actions open a page, which add words to
// today's, which only touch the window (those never reach here), and
// which this build does not understand.

/**
 * @typedef {{ kind: string, value?: string }} Action  as serialised by
 *   cli.rs (`#[serde(tag = "kind", content = "value")]`, kebab-case)
 * @typedef {{ open: "today" } | { open: "new" } | { open: "page", id: string }
 *   | { open: "pin", id: string } | { capture: string }
 *   | { attach: string } | { ignore: string }} Intent
 */

/**
 * @param {Action | null | undefined} action
 * @returns {Intent}
 */
export function intentFor(action) {
  const kind = action?.kind;
  const value = typeof action?.value === "string" ? action.value : "";
  switch (kind) {
    case "today":
      return { open: "today" };
    case "new-page":
      return { open: "new" };
    case "page":
      return value ? { open: "page", id: value } : { ignore: "a page link with no id" };
    case "pin":
      return value ? { open: "pin", id: value } : { ignore: "a pin link with no id" };
    case "capture":
      return value.trim() ? { capture: value } : { ignore: "nothing to capture" };
    case "file":
      return value ? { attach: value } : { ignore: "a file with no path" };
    // The window's own business, done in Rust before anything reaches the
    // page: toggle, show, hidden. Unknown is printed there as the usage.
    case "toggle":
    case "show":
    case "hidden":
      return { ignore: "the window's own" };
    case "unknown":
      return { ignore: `not understood: ${value}` };
    default:
      return { ignore: `no such action: ${String(kind)}` };
  }
}

/** The paragraph a capture adds to today's page: the text as written, one
 *  paragraph per line, blank lines dropped. */
export function captureNodes(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "")
    .map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] }));
}

/** What a link to this page or pin says on the clipboard. */
export function linkFor(kind, id) {
  if ((kind !== "page" && kind !== "pin") || !id) return null;
  return `shizumu://${kind}/${encodeURIComponent(id)}`;
}
