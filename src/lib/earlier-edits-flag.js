// earlier-edits-flag.js — the writer's `edit_earlier_pages` setting (0.8.3,
// story S3): off by default, synced like every setting not in
// LOCAL_ONLY_SETTINGS (op_log/mod.rs), read once and cached so the canvas
// can decide synchronously, and published to every surface that asked, so
// turning it on from the note on an earlier page makes that same page
// writable where it is (claim 101) without a reload.
//
// The rule itself lives in src/shell/page-writable.js (pageReadonly's
// `allowEarlierEdits`); this module only holds the writer's answer.

import { getSetting, setSetting } from "./api.js";

export const EARLIER_EDITS_KEY = "edit_earlier_pages";

let cached = false;
let loaded = false;
const listeners = new Set();

/** "true" is on; anything else, missing included, is off. */
export function parseEarlierEdits(raw) {
  return raw === "true" || raw === "1";
}

function publish() {
  for (const fn of listeners) {
    try { fn(cached); } catch (err) { console.error("edit earlier pages listener:", err); }
  }
}

/** Read the setting (once; later calls answer from the cache). An
 *  unreachable backend answers off: the safe side is the page as it was. */
export async function loadEarlierEdits({ force = false } = {}) {
  followSyncPulls();
  if (loaded && !force) return cached;
  try {
    cached = parseEarlierEdits(await getSetting(EARLIER_EDITS_KEY));
  } catch {
    cached = false;
  }
  loaded = true;
  publish();
  return cached;
}

/** Re-read after a sync pull: the setting syncs, and turned on at the
 *  other device it must open this one's earlier pages without a restart
 *  (story S3, claim 102 — the drafter caught the cache that never moved). */
export function refreshEarlierEdits() {
  return loadEarlierEdits({ force: true });
}

let following = false;
/** Follow the backend's `sync-pulled` event, once per page load. Safe in a
 *  browser (the demo, tests): no Tauri, nothing to follow. */
export function followSyncPulls(listenImpl = null) {
  if (following) return;
  following = true;
  const attach = (listen) => listen("sync-pulled", () => { refreshEarlierEdits(); });
  if (listenImpl) { attach(listenImpl); return; }
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__) return;
  import("@tauri-apps/api/event").then(({ listen }) => attach(listen)).catch(() => {});
}

/** The cached answer, for a synchronous decision. */
export function earlierEditsAllowed() {
  return cached;
}

/** Write the writer's choice, then tell every surface. The cache moves
 *  only after the write lands, so the canvas never opens a page on a
 *  setting the database does not hold. */
export async function setEarlierEdits(on) {
  await setSetting(EARLIER_EDITS_KEY, on ? "true" : "false");
  cached = !!on;
  loaded = true;
  publish();
  return cached;
}

/** Called with the current answer now and on every change; returns the
 *  unsubscribe. The Svelte store contract, so `$earlierEdits` works. */
export function subscribe(fn) {
  listeners.add(fn);
  fn(cached);
  return () => listeners.delete(fn);
}

export const earlierEdits = { subscribe };

/** Test seam: forget the cache and the listeners. */
export function _resetEarlierEdits() {
  cached = false;
  loaded = false;
  following = false;
  listeners.clear();
}
