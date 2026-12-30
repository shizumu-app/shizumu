// Pin row -> the TipTap JSON nodes that represent it inside a page.
//
// Two callers share this: the carry-forward sweep (Page.svelte, after a
// discrete trail is assigned for the first time) and the panel's "inject
// here" button (SharedObjectsPanel.svelte). They used to have separate
// implementations, and each broke exactly the case the other handled —
// because TipTapEditor stores a note pin's content in TWO shapes:
//
//   `pinContent = blockText`                        -> plain text
//   `pinContent = JSON.stringify({type:"doc",…})`   -> a serialized doc
//
// Both land in the same row with object_type "note". Carry-forward assumed
// JSON and dropped the pin outright when the parse failed, so plain-text
// notes vanished from a freshly-trailed page. Inject assumed plain text and
// pasted the raw JSON in as visible characters, and never applied the title
// to a note at all. One function, shape detected rather than assumed.
import { stripPinIdsFromJSON } from "./extensions/pin-id.js";
import { isBoardType } from "./extensions/block-title.js";
import { stripBlockIdsFromJSON } from "./block-id.js";
import { canHold } from "./content-format.js";
import { migrateDoc } from "./extensions/migrate-doc.js";

/**
 * @param {{id?:string, object_type?:string, title?:string|null, content?:string|null}|null} pin
 * @param {{keepPinIds?:boolean, schema?:import('@tiptap/pm/model').Schema|null}} [opts]
 *   keepPinIds: keep the pinId attrs on the returned nodes, so the injected
 *   block IS the pin rather than a copy of it. Off by default: carry-forward
 *   appends a fresh day's working copy and must not claim ownership of the
 *   pin it came from.
 *   schema: the schema the nodes will be parsed into (src/lib/app-schema.js).
 *   Given, a pin made by a newer build — a node, mark, attr or value this
 *   schema cannot hold (content-format.js) — yields NOTHING: the editor
 *   would drop what it cannot name and inject a lossy copy, or skip the
 *   nodes it cannot parse and inject half the pin. Never half.
 * @returns {Array<object>} TipTap JSON nodes, ready to append to a doc
 */
export function pinToNodes(pin, opts = {}) {
  if (!pin) return [];
  // Never the source block's blockId, in either mode: what lands is a new
  // block on this page (a pin still points at it through pinId when kept),
  // and the page's editor gives it an id of its own. Two blocks on two
  // pages sharing one id would make the id point at neither.
  const nodes = stripBlockIdsFromJSON(contentNodes(pin.content, opts));
  if (nodes.length === 0) return [];
  // Judged as loaded, after the load migrations, so a pin cached in an old
  // shape is not refused here for being old.
  if (opts.schema && !canHold(migrateDoc({ type: "doc", content: nodes }), opts.schema)) {
    console.warn(`pin ${pin.id ?? "?"} was made by a newer version; not put on the page`);
    return [];
  }
  return withTitle(nodes, pin.title);
}

/**
 * A pin's stored content as nodes, whichever shape it was written in.
 * Unparseable content is plain text — that's a real pin, not a broken one.
 */
function contentNodes(raw, { keepPinIds = false } = {}) {
  if (typeof raw !== "string") return [];
  const text = raw.trim();
  if (!text) return [];

  // Only attempt a parse when it could plausibly be one; `JSON.parse` on
  // prose is a thrown exception per pin otherwise.
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      // A pin's content reaches us in THREE shapes, and they must not be
      // conflated:
      //   [a, b]                          -> a bare node array
      //   {type:"doc", content:[a, b]}    -> a doc wrapper (confirmPin writes this)
      //   {type:"list", content:[li, li]} -> a SINGLE node (refresh_pin_caches
      //                                      re-caches the bare pinned node on
      //                                      every save)
      // The trap: reading `.content` off the third shape returns the list's
      // OWN children (listItems), dropping the `list` wrapper that carries the
      // blockTitle slot — so withTitle saw no board and stamped a bold title
      // line instead. Only a `doc` node's `.content` is a top-level node list;
      // any other single node IS the top-level node.
      const arr = Array.isArray(parsed) ? parsed
        : parsed?.type === "doc" && Array.isArray(parsed.content) ? parsed.content
        : parsed?.type ? [parsed]
        : Array.isArray(parsed?.content) ? parsed.content
        : null;
      // A doc that parsed but holds nothing is empty, not plain text —
      // returning the JSON as prose would be worse than returning nothing.
      // Stripping is the default because most callers want a copy. Inject
      // asks to keep them: without the id the injected block is inert —
      // refresh_pin_caches has nothing to match, so every edit to it updates
      // the page and never the pin, which is the whole complaint.
      if (arr) return keepPinIds ? arr : arr.map(stripPinIdsFromJSON);
    } catch {
      // Not JSON after all. Fall through and treat it as what it reads as.
    }
  }
  return [{ type: "paragraph", content: [{ type: "text", text }] }];
}

/**
 * Put the pin's title where the content can actually hold it.
 *
 * The authoritative title lives on the pin row; the cached content node may
 * carry a stale or null blockTitle. Board-type nodes have a blockTitle slot
 * to stamp. Everything else — a paragraph, a heading, a list — does not, so
 * the title becomes its own label line rather than being dropped. Untitled
 * identical blocks also share a shape, and appendNodesToDoc dedupes by
 * shape, so a lost title can silently merge two distinct pins into one.
 */
function withTitle(nodes, title) {
  const t = (title || "").trim();
  if (!t) return nodes;

  const idx = nodes.findIndex((n) => n && isBoardType(n.type));
  if (idx >= 0) {
    // The block's OWN blockTitle wins when it has one — that is the title the
    // user typed into the slot. Only fill the slot from `t` when it is empty.
    // Without this, injecting with a fallback title (the first content line,
    // when the pin's title column is blank) would overwrite a perfectly good
    // slot title with a line of body text.
    const existing = (nodes[idx].attrs?.blockTitle || "").trim();
    // Copy rather than mutate: the caller's array may be a parsed cache.
    const out = nodes.slice();
    out[idx] = { ...nodes[idx], attrs: { ...(nodes[idx].attrs || {}), blockTitle: existing || t } };
    return out;
  }

  if (saysItself(nodes, t)) return nodes;

  return [
    { type: "paragraph", content: [{ type: "text", text: t, marks: [{ type: "bold" }] }] },
    ...nodes,
  ];
}

// As long as a name gets when pinning takes it from the words
// (quickPinTitle's 60, less the spaces a cut can leave at its end).
const CUT_AT = 57;

/**
 * Is this name one the app took from the pin itself: its first line, whole
 * or cut short, or its file's filename? As a line of its own it would say the
 * same words twice. A short name the line merely starts with is the writer's.
 */
function saysItself(nodes, title) {
  const flat = (s) => s.replace(/\s+/g, " ").trim();
  const name = flat(title.replace(/…$/, ""));
  const first = flat(plainText(nodes[0]));
  if (name === first) return true;
  const cut = title.endsWith("…") || name.length >= CUT_AT;
  if (cut && name && first.startsWith(name)) return true;
  const file = flat(filenameIn(nodes[0]) ?? "");
  return !!file && (name === file || (cut && file.startsWith(name)));
}

const plainText = (node) => node?.text ?? (node?.content || []).map(plainText).join("");

function filenameIn(node) {
  if (node?.type === "attachment") return node.attrs?.filename ?? null;
  for (const child of node?.content || []) {
    const found = filenameIn(child);
    if (found) return found;
  }
  return null;
}

/**
 * Carry-forward pin rows (shared_objects with auto_insert=1) -> the nodes
 * injectCarryForwardPins appends to a freshly-trailed page.
 *
 * @param {Array<{id:string, object_type:string, title:string|null, content:string}>} pins
 * @param {{schema?:import('@tiptap/pm/model').Schema|null}} [opts] as pinToNodes:
 *   a pin this schema cannot hold is skipped whole, and the others still land.
 * @returns {Array<object>}
 */
export function buildCarryForwardNodes(pins, opts = {}) {
  const nodes = [];
  for (const pin of pins || []) nodes.push(...pinToNodes(pin, { schema: opts.schema ?? null }));
  return nodes;
}
