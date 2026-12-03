// A Y fragment as document JSON, with no schema in the way.
//
// The format guard (src/lib/content-format.js) judges a document before the
// editor holds it. On a continuous page with yjs_state the editor holds the
// Y fragment, not content_json, and the two can disagree: a merge can leave
// content_json readable while yjs_state holds a newer build's nodes
// (src-tauri/src/sync/merge.rs). The y-tiptap binding builds each node
// through this build's schema and DELETES the Y items it cannot build, and
// the deletion is a Y update like any other: it syncs.
//
// So the fragment is judged too, and judging needs it as JSON without the
// schema deciding what survives. y-prosemirror's yXmlFragmentToProsemirrorJSON
// is that walk (element name -> type, attributes -> attrs, text deltas ->
// text with marks, hashed mark names unhashed); it never consults a schema.

import * as Y from "yjs";
import { yXmlFragmentToProsemirrorJSON } from "y-prosemirror";
import { XML_FRAGMENT_KEY } from "./page-doc.js";

/**
 * The page's fragment as {type:"doc", content:[...]}, or null when the Y doc
 * has nothing in it (a fresh doc: there is nothing to judge).
 * @param {Y.Doc|null|undefined} ydoc
 */
export function fragmentJSON(ydoc) {
  if (!ydoc) return null;
  const frag = ydoc.get(XML_FRAGMENT_KEY, Y.XmlFragment);
  if (frag.length === 0) return null;
  const json = yXmlFragmentToProsemirrorJSON(frag);
  return json && typeof json === "object" ? { ...json, type: "doc" } : null;
}
