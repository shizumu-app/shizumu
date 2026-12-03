// WHERE A PIN'S RETITLE GOES ON ITS NODE, IF ANYWHERE.
//
// The desktop pin modal's header is the title surface for a pin, and its
// save hands the panel and memory the edited node to splice into the page.
// A title used to be written onto that node's head as `blockTitle`
// whatever its type. Only the boards declare that attr (block-title.js
// BOARD_TYPES); on a paragraph or a heading it is an attr the schema does
// not have, and the splice is raw JSON, so the stored page then held
// paragraph.blockTitle and this build's format guard (content-format.js)
// opened the writer's own page read-only as made by a newer version
// (review of 1.0, 2026-11-30).
//
// The rule: the title rides on the head node only when its type declares
// blockTitle. Otherwise the node is left alone, and the title's home is the
// pin row (pin-title-authority.js, which the panel and memory already ask).
//
// CLAUDE.md: decisions live in pure modules. Nothing here touches an editor.

/**
 * @param {any} schema  a ProseMirror schema
 * @param {string} typeName
 * @param {string} attr
 */
export function declaresAttr(schema, typeName, attr) {
  const type = schema?.nodes?.[typeName];
  const attrs = type?.spec?.attrs || type?.attrs || {};
  return Object.prototype.hasOwnProperty.call(attrs, attr);
}

/**
 * The edited node with `title` as its head's blockTitle, when the head can
 * hold one; the node unchanged otherwise. A doc of several blocks carries
 * the title on its first, as the stored row does. Never mutates its input.
 * @param {any} node  one block, or { type: "doc", content: [...] }
 * @param {string|null} title
 * @param {any} schema
 */
export function withHeadTitle(node, title, schema) {
  if (!node || typeof node !== "object") return node;
  if (node.type === "doc") {
    const blocks = Array.isArray(node.content) ? node.content : [];
    if (blocks.length === 0) return node;
    const head = withHeadTitle(blocks[0], title, schema);
    return head === blocks[0] ? node : { ...node, content: [head, ...blocks.slice(1)] };
  }
  if (!declaresAttr(schema, node.type, "blockTitle")) return node;
  return { ...node, attrs: { ...(node.attrs || {}), blockTitle: title } };
}
