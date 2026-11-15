// src/lib/bar-visibility.js — the MobileActionBar's visibility as a pure
// function of current state. The bar vanished until app-restart when a
// sheet's hideBar navstack entry outlived the sheet (never popped) — a
// latch. Deriving visibility per-render from live inputs (and sweeping
// stale entries on space change via navstack's navPopAll) leaves nothing
// to stick: there is no stored "hidden" flag anywhere for a stale entry
// to freeze.
//
// THE SECOND LATCH (0.8.3): it also hid under `keyboardOpen`, a belief from
// the viewport that froze true on a Galaxy A34 and left the bar gone for the
// session. The gate stays; its witness is `typing`, a focus fact
// (text-focus.js) that leaves the moment focus leaves the text.
export function barVisible({ hideBarNav, typing = false }) {
  return !hideBarNav && !typing;
}
