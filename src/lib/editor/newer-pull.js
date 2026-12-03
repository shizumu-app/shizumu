// A SYNC PULL THAT A NEWER BUILD WROTE, AND A SAVE THIS ONE STILL HOLDS.
//
// pull-reload.js puts a pull off while a save is pending: the pending save
// is the later write, and sync settles a page edited in two places by the
// newest write. That is right between two copies this build can both hold.
// It is wrong when the pulled copy holds something this build cannot name
// (src/lib/content-format.js): the host answers "deferred" by saving now,
// the save carries this build's copy, which cannot carry the newer parts,
// and the newer device's blocks are gone on both. Measured by review of
// 1.0.0 against the format guard; EditorCore-format-guard-pending.test.js.
//
// So a pull this build cannot hold always wins over a pending local save.
// The local typing is kept aside (kept-unsaved.js), never written over the
// newer copy. The same when the pull differs only in an attr this build
// cannot name: parsed, it compares "same", and the pending timer would have
// saved over it.
//
// And a page already guarded has nothing to save (every save is refused),
// so a timer pending there is not a reason to put a pull off.

import { pullReload } from "./pull-reload.js";

/**
 * @param {object} args
 * @param {boolean} args.unreadable - the pulled copy holds parts this build cannot name
 * @param {boolean} args.guarded - the page open now is already one this build cannot hold
 * @param {boolean} args.pendingSave - the editor has typing it has not saved yet
 * @param {string} args.current - the editor's document, comparable form
 * @param {string} args.incoming - the pulled document, comparable form
 * @returns {{ decision: "apply"|"deferred"|"same", keepLocal: boolean }}
 *   keepLocal: the editor's unsaved copy must be kept aside before applying
 */
export function newerPullDecision({ unreadable, guarded, pendingSave, current, incoming }) {
  if (unreadable && !guarded) return { decision: "apply", keepLocal: !!pendingSave };
  const decision = pullReload({ pendingSave: !!pendingSave && !guarded, current, incoming });
  return { decision, keepLocal: false };
}
