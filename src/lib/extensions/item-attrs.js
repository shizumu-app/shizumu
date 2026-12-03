// The attribute half of src/lib/item-attrs.js: blockId, blockState and
// blockStateAt declared on listItem and qaPair, so a page 1.1 saved keeps
// them here. Declaration only. Nothing assigns an id (block-id.js's
// BLOCK_ID_TYPES stays the pinnable list, so no item here is given one: an
// id 1.0 minted would be one 1.1 never derived), nothing renders, nothing
// parses back from HTML. `keepOnSplit: false`, as 1.1 has them: the second
// half of a split item is a new item, with no id and no state.

import { Extension } from "@tiptap/core";
import { ITEM_ATTR_TYPES } from "../item-attrs.js";

const carried = { default: null, keepOnSplit: false, parseHTML: () => null, renderHTML: () => ({}) };

export const ItemAttrs = Extension.create({
  name: "itemAttrs",

  addGlobalAttributes() {
    return [
      {
        types: [...ITEM_ATTR_TYPES],
        attributes: {
          blockId: { ...carried },
          blockState: { ...carried },
          blockStateAt: { ...carried },
        },
      },
    ];
  },
});
