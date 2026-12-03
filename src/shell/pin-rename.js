// A board pin's title, written into the doc that holds it.
//
// The shell's pin sheet can rename a pin whose node is on some other page,
// or on this page while the editor is not mounted. For a board the title
// has to reach the NODE (pin-title-authority.js: the doc is authoritative
// for a `blockTitle` slot, and a row write would be overwritten by the
// next save of that page), so the source page is loaded, the node carrying
// the pinId gets its slot rewritten, and the page is saved back with the
// pin-refresh hook. This is the walk. It is the desktop's `walkAndSetTitle`
// (SharedObjectsPanel.svelte) as a pure function, here rather than shared
// because that file is the stability session's and this tree carries its
// own copy of the rename route.
//
// The whole doc is walked, not just the top level: a pinned board can sit
// inside a list item, and `spliceNodeAtPinId` finds it at any depth too.

import { withPinRun } from "../lib/pin-run.js";
import { declaresAttr } from "../lib/pin-title-attr.js";
import { appSchema } from "../lib/app-schema.js";

/**
 * The slot is written only where the node's type declares it
 * (pin-title-attr.js `declaresAttr`). This route is reached behind
 * pinTitleAuthority, which reads the pin ROW, and the node on the page can
 * since have become a type with no slot; the walk is raw JSON, so writing
 * it anyway put an attr the schema lacks into the stored page, and this
 * build's format guard then opened the writer's own page read-only as made
 * by a newer version. Such a node is left alone, and the doc comes back as
 * the SAME object, which the caller reads as "nowhere to put the title".
 *
 * @param {object} node a TipTap doc or any node inside one
 * @param {string} pinId
 * @param {string|null} title null clears the slot, which is what the pin
 *   sheet sends for an emptied title field — and what `extract_block_title`
 *   (commands.rs) reads as "the key is there and empty; clear the row".
 * @param {object} [schema] the schema to ask; the app's own by default
 * @returns {object} a new tree when the title landed, the input itself when
 *   it did not; the input is never mutated
 */
export function withTitleAtPinId(node, pinId, title, schema = appSchema()) {
  if (!node || typeof node !== "object") return node;
  if (node.attrs?.pinId === pinId) {
    if (!declaresAttr(schema, node.type, "blockTitle")) return node;
    return { ...node, attrs: { ...(node.attrs || {}), blockTitle: title } };
  }
  if (Array.isArray(node.content)) {
    let changed = false;
    const content = node.content.map((c) => {
      const next = withTitleAtPinId(c, pinId, title, schema);
      if (next !== c) changed = true;
      return next;
    });
    return changed ? { ...node, content } : node;
  }
  return node;
}

/**
 * The same walk, replacing the whole NODE rather than one of its attrs:
 * the pinned block becomes `nodes`, in place, in a copy of the doc.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────
 *
 * A pin is a pointer plus a cached copy (CLAUDE.md's pointer clause), and
 * the shell wrote an edited pin to the CACHE alone. A writer who fixed a
 * table on its pin screen then found the page it came from still showing
 * the old one: "updating pins does not reflect change in the page where
 * pin exist". The desktop's panel has always spliced — same-page through
 * the live editor, cross-page through a load, this walk and a save — and
 * `refresh_pin_caches` (commands.rs) re-derives the cache from the node
 * afterwards, which is what keeps the two from disagreeing. This is the
 * cross-page half of that.
 *
 * MANY NODES, NOT ONE. A pin can be several blocks (made from a
 * selection over them), and an edit can split one block in two. The pin's
 * whole run is replaced once, where it began, and every edited block
 * carries the id: `withPinRun` (src/lib/pin-run.js), whose header has the
 * rule and the bug it closed. This used to put the edit in place of EVERY
 * stamped block — a three-block pin came back three times.
 *
 * @param {object} node a TipTap doc or any node inside one
 * @param {string} pinId
 * @param {object[]} nodes the blocks to put in its place; an empty list
 *   leaves the doc alone, because deleting a pinned block is `unpin`'s
 *   job and not a save's.
 * @returns {object} a new tree; the input is not mutated
 */
export function withNodesAtPinId(node, pinId, nodes) {
  return withPinRun(node, pinId, nodes);
}
