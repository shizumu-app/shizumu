// page-being-opened.js — which page the blank-page sweep must spare when the
// page view mounts (0.8.4, story S125 claim 144). Page sweeps blank pages on
// mount; a desktop action may have just made the one it is opening (with
// memory open, shizumu --new-page makes a blank page, then switches to the
// page view), and the sweep took it.

/**
 * The id of the page `continueFocus` takes the writer to, or null.
 * continueFocus is a memory row ({ page_id, date, page_number }) or a page
 * just made ({ id, date, page_number }, App.svelte's drainDesktopActions).
 * @param {{ page_id?: string, id?: string } | null | undefined} continueFocus
 * @returns {string | null}
 */
export function pageBeingOpened(continueFocus) {
  if (!continueFocus || typeof continueFocus !== "object") return null;
  const id = continueFocus.page_id ?? continueFocus.id;
  return typeof id === "string" && id ? id : null;
}
