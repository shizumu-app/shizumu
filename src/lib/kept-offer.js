// WHAT A PAGE SAYS WHEN A NEWER BUILD'S COPY ARRIVED OVER UNSAVED TYPING.
//
// EditorCore lets a sync pull this build cannot hold win over a pending
// save (newer-pull.js), and keeps the writer's unsaved words aside in this
// device's storage (kept-unsaved.js), handing them to the host on
// onFormatGuard as `kept`. Until this module, no host read it: the words
// were kept and the writer was never told, so typing over a newer copy
// looked exactly like typing that vanished.
//
// So the page says it in one line, and offers the one thing this build can
// do with the words: put them on a new page today, which it can write.
// Never back onto the guarded page: writing there is what the guard stops.
//
// CLAUDE.md: decisions live in pure modules. Page.svelte and the phone's
// PageScreen render the line and pass the effect.

export const KEPT_LINE = "what you typed just before is kept on this device, not saved over the newer copy.";
export const KEPT_CHOICE = { id: "kept", label: "copy it to a new page today" };

/**
 * The kept copy a host holds, from the reports it receives. A report with
 * `kept` replaces it; a later report for the same page without one leaves
 * it standing (the words are still kept); a report for another page lets go.
 * @param {{pageId: string|null, kept: object}|null} prev
 * @param {{pageId?: string|null, kept?: object}|null|undefined} report
 * @returns {{pageId: string|null, kept: object}|null}
 */
export function heldKept(prev, report) {
  if (!report) return prev ?? null;
  const pageId = report.pageId ?? null;
  if (report.kept) return { pageId, kept: report.kept };
  if (prev && prev.pageId === pageId) return prev;
  return null;
}

/**
 * The line for the page on screen, or null when it has nothing to say.
 * @param {{pageId: string|null, kept: object}|null} held  from heldKept
 * @param {string|null|undefined} pageId  the page on screen
 * @param {{taken?: string|null}} [o]  the `at` of a copy already put on a new page
 * @returns {{kind: "kept", text: string, choices: Array<{id: string, label: string}>, doc: object}|null}
 */
export function keptOffer(held, pageId, { taken = null } = {}) {
  if (!held || !pageId || held.pageId !== pageId) return null;
  if (taken && held.kept?.at === taken) return null;
  const doc = keptDoc(held.kept);
  if (!doc) return null;
  return { kind: "kept", text: KEPT_LINE, choices: [KEPT_CHOICE], doc };
}

/**
 * The kept copy as a doc a new page can hold: parsed, and with every pinId
 * dropped, because a pin points at the page it came from and a second node
 * carrying its id on another page would be two homes for one pin.
 * @param {{json?: string}|null|undefined} kept
 * @returns {object|null}  null when it does not parse or holds no blocks
 */
export function keptDoc(kept) {
  let doc;
  try {
    doc = JSON.parse(kept?.json);
  } catch {
    return null;
  }
  if (!doc || doc.type !== "doc" || !Array.isArray(doc.content) || doc.content.length === 0) return null;
  return withoutPinIds(doc);
}

function withoutPinIds(node) {
  if (!node || typeof node !== "object") return node;
  let out = node;
  if (node.attrs && Object.prototype.hasOwnProperty.call(node.attrs, "pinId")) {
    const { pinId: _drop, ...rest } = node.attrs;
    out = { ...out, attrs: rest };
  }
  if (Array.isArray(node.content)) out = { ...out, content: node.content.map(withoutPinIds) };
  return out;
}
