// CAN THIS BUILD HOLD THIS DOCUMENT WITHOUT CHANGING IT?
//
// A page written by a newer build can carry what this one does not know: a
// node type, a mark, an attr, or a value outside one of the closed lists
// below. Opening it as if it were ours destroys it, and the editor does it
// quietly:
//
//   - an unknown node type or mark makes TipTap's createNodeFromContent
//     (enableContentCheck off, the default) replace the WHOLE document with
//     an empty one, with only a console.warn, and the next edit saves the
//     blank page;
//   - an unknown attr is dropped by prosemirror-model's computeAttrs, so the
//     next save writes the node without it (no content check catches this);
//   - on a continuous trail bound to Yjs, docFromTipTapJson throws and
//     y-tiptap's createNodeFromYElement DELETES the Y items whose type it
//     does not know: a real CRDT deletion that syncs.
//
// So every surface that loads stored content and could write it back asks
// here first (EditorCore, the pin modal, carry-forward and inject, the pin
// edit route). A document that fails is shown, read-only, and never saved.
//
// The walk is over raw JSON, never a parsed node: parsing is exactly the step
// that loses what this build cannot name. Run it AFTER the load migrations
// (extensions/migrate-doc.js), so a page in an old shape we still know how
// to migrate stays editable.
import { BLOCK_STATES } from "./block-state.js";
import { CHART_KINDS } from "./extensions/chart.js";
import { VALID_MARKERS } from "./extensions/unified-list.js";
import { ATTACHMENT_KINDS, ATTACHMENT_DISPLAYS } from "./extensions/attachment.js";
import { HEADING_LEVELS } from "./render/heading-levels.js";
import { ITEM_STATES } from "./item-attrs.js";

/** What a read-only page made by a newer build says, where the earlier-day
 *  line sits. The pin modal says the same. */
export const NEWER_VERSION_LINE = "made in a newer version — update to edit this page. nothing here is lost.";

/** The attrs whose values are a closed list in this build, read from the
 *  modules that own them. A value outside the list is a newer build's. A
 *  missing (null/undefined) value is not: the attr's default applies, and a
 *  block written before the attr existed is ours. */
export const CLOSED_VALUES = Object.freeze({
  chart: { kind: CHART_KINDS },
  heading: { level: HEADING_LEVELS },
  // blockState on items and pairs is 1.1's (item-attrs.js): carried here.
  listItem: { marker: [...VALID_MARKERS], blockState: ITEM_STATES.listItem },
  qaPair: { blockState: ITEM_STATES.qaPair },
  attachment: { kind: ATTACHMENT_KINDS, display: ATTACHMENT_DISPLAYS },
  ...Object.fromEntries(Object.entries(BLOCK_STATES).map(([type, states]) => [type, { blockState: states }])),
});

/** The attrs a node or mark type declares, global attributes included
 *  (TipTap's getSchema folds addGlobalAttributes into each spec). */
function declaredAttrs(type) {
  return type?.spec?.attrs || type?.attrs || {};
}

function isObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/**
 * Everything in `docJSON` this schema cannot hold as it is.
 *
 * @param {any} docJSON a TipTap/ProseMirror document as JSON
 * @param {import('@tiptap/pm/model').Schema} schema
 * @returns {Array<{ path: string, kind: "node"|"mark"|"attr"|"value", name: string, value?: any }>}
 *   `path` is the index path of the node from the doc ("" is the doc, "0.2"
 *   the third child of the first block).
 */
export function unreadableParts(docJSON, schema) {
  const out = [];
  if (!schema) return out;
  const walk = (node, path) => {
    if (!isObject(node) || typeof node.type !== "string") {
      out.push({ path, kind: "node", name: String(node?.type ?? typeof node) });
      return;
    }
    const type = schema.nodes[node.type];
    if (!type) {
      // Nothing under an unknown node is checked: none of it can be held.
      out.push({ path, kind: "node", name: node.type });
      return;
    }
    if (isObject(node.attrs)) {
      const declared = declaredAttrs(type);
      const closed = CLOSED_VALUES[node.type] || {};
      for (const [key, value] of Object.entries(node.attrs)) {
        if (!(key in declared)) {
          out.push({ path, kind: "attr", name: `${node.type}.${key}` });
        } else if (closed[key] && value != null && !closed[key].includes(value)) {
          out.push({ path, kind: "value", name: `${node.type}.${key}`, value });
        }
      }
    }
    if (Array.isArray(node.marks)) {
      for (const mark of node.marks) {
        const markType = isObject(mark) && typeof mark.type === "string" ? schema.marks[mark.type] : null;
        if (!markType) {
          out.push({ path, kind: "mark", name: String(mark?.type ?? typeof mark) });
          continue;
        }
        if (isObject(mark.attrs)) {
          const declared = declaredAttrs(markType);
          for (const key of Object.keys(mark.attrs)) {
            if (!(key in declared)) out.push({ path, kind: "attr", name: `${mark.type}.${key}` });
          }
        }
      }
    }
    if (Array.isArray(node.content)) {
      node.content.forEach((child, i) => walk(child, path === "" ? String(i) : `${path}.${i}`));
    }
  };
  walk(docJSON, "");
  return out;
}

/** True when this schema holds `docJSON` with nothing lost. */
export function canHold(docJSON, schema) {
  return unreadableParts(docJSON, schema).length === 0;
}

/** Text under a node, its block children separated by a space. */
function textOf(node) {
  if (!isObject(node)) return "";
  if (typeof node.text === "string") return node.text;
  if (!Array.isArray(node.content)) return "";
  let out = "";
  for (const child of node.content) {
    const t = textOf(child);
    if (!t) continue;
    const inline = isObject(child) && child.type === "text";
    out += out && !inline ? ` ${t}` : t;
  }
  return out;
}

/**
 * A copy of `docJSON` this schema can parse, for SHOWING a document it
 * cannot hold. Never saved: the editor that shows it refuses every save
 * (EditorCore's `guarded`), so the stored copy, untouched, stays the page.
 *
 * An unknown node becomes its text (inside a textblock) or a paragraph of
 * its text (anywhere else), or nothing when it has none. Unknown marks and
 * attrs are left off. A value outside a closed list is KEPT: it parses, and
 * the node's own view says it is a newer build's (the chart does).
 *
 * @param {any} docJSON @param {import('@tiptap/pm/model').Schema} schema
 */
export function readableCopy(docJSON, schema) {
  const fix = (node, parentType) => {
    if (!isObject(node) || typeof node.type !== "string") return [];
    if (node.type === "text") {
      if (typeof node.text !== "string" || node.text === "") return [];
      const marks = Array.isArray(node.marks)
        ? node.marks.filter((m) => isObject(m) && schema.marks[m.type]).map((m) => keepDeclared(m, schema.marks[m.type]))
        : [];
      return [{ type: "text", text: node.text, ...(marks.length ? { marks } : {}) }];
    }
    const type = schema.nodes[node.type];
    if (!type) {
      const text = textOf(node);
      if (!text) return [];
      return parentType?.isTextblock
        ? [{ type: "text", text }]
        : [{ type: "paragraph", content: [{ type: "text", text }] }];
    }
    const out = keepDeclared(node, type);
    if (Array.isArray(node.marks)) {
      const marks = node.marks.filter((m) => isObject(m) && schema.marks[m.type]).map((m) => keepDeclared(m, schema.marks[m.type]));
      if (marks.length) out.marks = marks; else delete out.marks;
    }
    if (Array.isArray(node.content)) out.content = node.content.flatMap((c) => fix(c, type));
    return [out];
  };
  const root = isObject(docJSON) && docJSON.type === "doc" ? docJSON : { type: "doc", content: [docJSON] };
  const [doc] = fix(root, null);
  return doc ?? { type: "doc", content: [] };
}

function keepDeclared(nodeOrMark, type) {
  const out = { ...nodeOrMark };
  if (isObject(nodeOrMark.attrs)) {
    const declared = declaredAttrs(type);
    out.attrs = Object.fromEntries(Object.entries(nodeOrMark.attrs).filter(([k]) => k in declared));
  }
  return out;
}
