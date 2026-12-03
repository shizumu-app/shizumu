// WHAT 1.1 STORES ON A LIST ITEM AND A QUESTION PAIR, SO 1.0 KEEPS IT.
//
// 1.1 (release/v0.9.0) gives every listItem and qaPair a lasting `blockId`
// of its own (block-id.js ITEM_ID_TYPES there, commit 7e64c333), and
// stores a task's or a question's state on the item or pair as
// `blockState`, with `blockStateAt` the local date of the change
// (block-kind.js KIND_STATES there, df4d496c):
//
//   task      done is the item's `checked`; "dropped" is stored; open is
//             neither.
//   question  "answered" (marked with nothing written) and "dropped" are
//             stored; open is never stored.
//
// Undeclared here, those attrs made every 1.1 page with a list one this
// build's format guard (content-format.js) opened read-only. Declared
// (extensions/item-attrs.js), the editor keeps them through a load and a
// save and draws nothing new: a dropped task shows here as an open one,
// and its state is still there when 1.1 opens the page again.
//
// The closed lists are 1.1's table for the kind each type holds, every
// state of it: a value outside them is a newer build's, and the guard says
// so. 1.0 never writes any of these attrs itself; it only carries them.

/** The types inside a block that 1.1 gives an id and a state. */
export const ITEM_ATTR_TYPES = Object.freeze(["listItem", "qaPair"]);

/** type -> the states 1.1's block-kind.js table gives the kind it holds. */
export const ITEM_STATES = Object.freeze({
  listItem: Object.freeze(["open", "done", "dropped"]),
  qaPair: Object.freeze(["open", "answered", "dropped"]),
});
