// WHERE A CAPTURED LINE GOES WHEN TODAY'S PAGE CANNOT TAKE IT.
//
// `shizumu --capture "..."` and shizumu://capture add a line to today's page
// (desktop-actions.js). Today's page can refuse it: a page made by a newer
// version is read-only here (content-format.js, the format guard), and an
// editor that never comes up gives applyWhenReady nothing to take it. Both
// used to end in a console.warn, and the line the writer sent was gone
// (review of 1.0, 2026-11-30).
//
// The choice, and why: the line goes on a NEW PAGE TODAY, which the app
// then opens. It is the writer's own words, sent to today, and today is
// where they land, on a page this build can write. Not a refusal that
// keeps the text in a notice: a notice goes away and the text with it, and
// the writer asked to write, not to be told. Not today's guarded page
// either: writing there is exactly what the guard exists to stop. The new
// page is visible the moment it opens, so nothing happens behind the
// writer's back: they see their line on a fresh page and the rail shows
// the page beside the one they could not write.
//
// CLAUDE.md: decisions live in pure modules. The page passes the effects.
import { captureNodes } from "./desktop-actions.js";

/**
 * @param {string} text  the captured text
 * @param {object} a
 * @param {boolean} a.writable  today's page, as the page sees it, can take writing
 * @param {(nodes: any[]) => Promise<any>} a.append  add the nodes to today's open page; truthy when it took them
 * @param {(doc: any) => Promise<boolean>} a.newPageWith  make a new page today holding `doc`, and open it
 * @returns {Promise<"today"|"new-page"|null>}  where the line went; null only when nothing could hold it
 */
export async function placeCapture(text, { writable, append, newPageWith }) {
  const nodes = captureNodes(text);
  if (nodes.length === 0) return null;
  if (writable) {
    let took = null;
    try { took = await append(nodes); } catch (err) { console.error("capture: appending to today's page failed:", err); }
    if (took) return "today";
  }
  try {
    if (await newPageWith({ type: "doc", content: nodes })) return "new-page";
  } catch (err) {
    console.error("capture: a new page for the line failed:", err);
  }
  // Nothing held it. The line is at least in the log, word for word, so it
  // can be found again.
  console.error("capture: nowhere could take this line:", String(text));
  return null;
}
