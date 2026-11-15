// text-focus.js — is the writer in a text field? A focus FACT, read from the
// DOM, for the gates that used to ask the keyboard store instead (0.8.3).
//
// THE LATCH THIS ENDS (desktop tree; the shell's half was 6700abe7). On a
// Galaxy A34 every viewport-height API froze at the keyboard-up value and
// never recovered, so `keyboardOpen` stayed true for the session. Three
// gates read it: the bottom bar hid (bar-visibility.js), every edge swipe
// died (swipe-intent.js), the view-switch flick never armed
// (gesture-arming.js). The only way out of a screen depended on a belief
// nothing could falsify. Focus can be falsified: tap outside the text and
// it is gone.
//
// On `focusout` the browser has already moved activeElement to BODY, so
// relatedTarget — where focus is GOING — is read first: a tap from one field
// to the next is not a pause in writing. The callback runs in a microtask:
// a focused element removed from the DOM fires focusout SYNCHRONOUSLY,
// mid-render, and Svelte 5 refuses a state write made then.

import { isTextFieldElement } from "./keyboard-state.js";

/**
 * @param {(typing: boolean) => void} onChange  called now and on every change
 * @param {{ win?: Window, defer?: (fn: () => void) => void }} [opts]
 * @returns {() => void} stop
 */
export function watchTextFocus(onChange, { win = typeof window !== "undefined" ? window : undefined, defer = queueMicrotask } = {}) {
  if (!win) return () => {};
  const read = (event) => {
    const incoming = event?.type === "focusout" ? event.relatedTarget : null;
    const next = isTextFieldElement(incoming) || isTextFieldElement(win.document.activeElement);
    defer(() => onChange(next));
  };
  read();
  win.addEventListener("focusin", read);
  win.addEventListener("focusout", read);
  return () => {
    win.removeEventListener("focusin", read);
    win.removeEventListener("focusout", read);
  };
}
