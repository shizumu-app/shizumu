// TYPING THAT A NEWER BUILD'S COPY ARRIVED OVER, KEPT WHERE IT CAN BE FOUND.
//
// A sync pull can bring a copy of the open page that a newer build wrote:
// a node, mark or attr this build cannot name (src/lib/content-format.js).
// If the writer typed in the second before the pull, those words exist only
// in the editor. Saving them is not an option: page blobs are last-write-
// wins, so the save would replace the newer copy on both devices and its
// blocks would be gone. So the newer copy wins on screen (read-only), and
// the words are put here instead of being thrown away.
//
// Kept in this device's localStorage under one key per page, newest last,
// a few at most. Every read and write is failable (a private window, blocked
// storage) and never throws: losing the keep must not break the reload.
//
// CLAUDE.md: a decision lives in a pure module, where a test can reach it.

export const KEPT_PREFIX = "shizumu.unsaved-over-newer.";
export const KEPT_MAX = 10;

/** The storage key for one page's kept copies. */
export function keptKey(pageId) {
  return `${KEPT_PREFIX}${pageId ?? "unknown"}`;
}

/**
 * Every copy kept for this page, oldest first; [] when none or unreadable.
 * @param {Storage|null|undefined} storage
 * @param {string|null|undefined} pageId
 * @returns {Array<{ pageId: string|null, at: string, text: string, json: string }>}
 */
export function readKeptUnsaved(storage, pageId) {
  try {
    const raw = storage?.getItem(keptKey(pageId));
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/**
 * Keep one unsaved copy. Returns the entry kept (also when storage failed,
 * so the caller can still hand it to its host), or null when there is
 * nothing to keep.
 * @param {Storage|null|undefined} storage
 * @param {{ pageId: string|null|undefined, json: string, text: string, at?: string }} copy
 */
export function keepUnsaved(storage, { pageId, json, text, at }) {
  if (typeof json !== "string" || !json) return null;
  const entry = { pageId: pageId ?? null, at: at ?? new Date().toISOString(), text: text ?? "", json };
  try {
    const list = readKeptUnsaved(storage, pageId);
    list.push(entry);
    storage?.setItem(keptKey(pageId), JSON.stringify(list.slice(-KEPT_MAX)));
  } catch {
    // Storage full or blocked: the entry still goes to the host.
  }
  return entry;
}
