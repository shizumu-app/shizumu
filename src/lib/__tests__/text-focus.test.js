import { describe, it, expect, afterEach } from "vitest";
import { watchTextFocus } from "../text-focus.js";

const now = (fn) => fn(); // run the deferred write at once, for the test

afterEach(() => { document.body.innerHTML = ""; });

describe("watchTextFocus: a focus fact, not a keyboard belief", () => {
  it("true while a text field holds focus, false the moment it leaves", () => {
    document.body.innerHTML = `<textarea id="t"></textarea><button id="b">x</button>`;
    const seen = [];
    const stop = watchTextFocus((v) => seen.push(v), { defer: now });
    document.getElementById("t").focus();
    document.getElementById("b").focus();
    stop();
    // Nothing can hold it true once focus is gone: the latch was a belief
    // about a keyboard, this is a fact about the DOM.
    // focusout and focusin both report a move, so compare transitions.
    const changes = seen.filter((v, i) => i === 0 || v !== seen[i - 1]);
    expect(changes).toEqual([false, true, false]);
  });

  it("a tap from one field to the next is not a pause in writing", () => {
    document.body.innerHTML = `<input id="a"><input id="b">`;
    const seen = [];
    const stop = watchTextFocus((v) => seen.push(v), { defer: now });
    document.getElementById("a").focus();
    document.getElementById("b").focus();
    stop();
    expect(seen.slice(1).every(Boolean)).toBe(true);
  });
});
