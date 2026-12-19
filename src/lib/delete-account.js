// Deleting a sync account, in the app (App Store rule 5.1.1(v)): whether a
// device may offer it, and what it says. One module for the phone shell
// (src/shell/sync-model.js) and the desktop (SyncSettings.svelte), so the
// two never describe the same act differently.
//
// `sync_delete_account` signs `DELETE /v1/users/<uid>` with this device's
// key. The relay (0.3.0) cancels every live subscription of the account at
// the payment provider and answers with what it could not cancel
// (`billing.by_hand`); the app passes that on as `byHand`.

const trimSlash = (u) => String(u ?? "").replace(/\/+$/, "");

/**
 * May this device offer `delete account`: an account it is still on (not
 * revoked: the relay refuses a removed device), on the hosted relay (a
 * self-hosted relay belongs to whoever runs it and answers
 * `endpoint_disabled`).
 *
 * @param {{configured?: boolean, revoked?: boolean, relay_url?: string|null}|null} status
 * @param {string} hostedRelayUrl
 * @returns {boolean}
 */
export function deleteAccountShows(status, hostedRelayUrl) {
  if (!status?.configured || status.revoked) return false;
  return Boolean(hostedRelayUrl) && trimSlash(status.relay_url) === trimSlash(hostedRelayUrl);
}

/**
 * The notes, for the device the writing stays on.
 *
 * @param {string} here  "this phone" or "this computer"
 */
export function deleteAccountNotes(here = "this phone") {
  return Object.freeze({
    ask: `this deletes the account on the relay, with every device on it and everything it holds there. it cannot be undone. your writing stays on ${here}, and your other devices stop syncing. a paid plan on the account stops renewing.`,
    failed: `the relay could not be reached, so nothing was deleted. try again when ${here} is online.`,
    byHand:
      "the account is deleted. a paid plan on it could not be stopped from here and may renew: write to hello@shizumu.app and it is cancelled for you.",
  });
}

/**
 * What the confirm says, and its two actions: `stay` first and the
 * destructive one last. After a delete whose plan the relay could not
 * cancel, the account is gone: only the note and `done` remain.
 *
 * @param {{failed?: boolean, byHand?: number, here?: string}} [opts]
 * @returns {{ note: string, stay: string, confirm: string|null }}
 */
export function deleteAccountWords({ failed = false, byHand = 0, here = "this phone" } = {}) {
  const notes = deleteAccountNotes(here);
  if (byHand > 0) return { note: notes.byHand, stay: "done", confirm: null };
  return {
    note: failed ? notes.failed : notes.ask,
    stay: "keep the account",
    confirm: "delete the account",
  };
}
