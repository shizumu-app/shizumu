// WHAT THE LINE ABOVE THE DESKTOP PAGE SAYS, AND WHETHER THE PAGE TAKES
// WRITING, once the content-format guard has had its say.
//
// The earlier-day mark (src/shell/page-writable.js, earlierPageMark) is the
// shell's and both trees render it. A page made by a newer build is a second
// reason a page is read-only, reported by the editor (EditorCore's
// onFormatGuard), and it wins: an earlier page that is also a newer build's
// cannot be opened for editing by "edit earlier pages", so that choice is
// not offered. "write today" still is, on an earlier page.
import { NEWER_VERSION_LINE } from "./content-format.js";

/**
 * Is the page on screen one the editor reported it cannot hold? A report
 * is for the page it names: on a page switch the last report is the page
 * left behind until the editor judges the new one, and it must not lock
 * (or unlock) the page arriving.
 * @param {{pageId?: string|null, guarded?: boolean}|null|undefined} report
 * @param {string|null|undefined} pageId
 */
export function formatGuardedOn(report, pageId) {
  return !!report && !!pageId && report.pageId === pageId && report.guarded === true;
}

/**
 * @param {{ earlier: {kind: string, text: string, choices: Array<{id: string, label: string}>}|null, guarded: boolean }} a
 * @returns {{kind: string, text: string, choices: Array<{id: string, label: string}>}|null}
 */
export function canvasMark({ earlier = null, guarded = false } = {}) {
  if (!guarded) return earlier;
  const today = (earlier?.choices || []).some((c) => c.id === "today");
  return {
    kind: "newer-version",
    text: NEWER_VERSION_LINE,
    choices: today ? [{ id: "today", label: "write today" }] : [],
  };
}
