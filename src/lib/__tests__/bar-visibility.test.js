import { describe, it, expect } from "vitest";
import { barVisible } from "../bar-visibility.js";

describe("barVisible", () => {
  it("visible in the default state", () => {
    expect(barVisible({ hideBarNav: false, typing: false })).toBe(true);
  });
  it("hidden while a sheet requests it", () => {
    expect(barVisible({ hideBarNav: true, typing: false })).toBe(false);
  });
  it("hidden while the writer is in the text, back the moment focus leaves — no latch", () => {
    expect(barVisible({ hideBarNav: false, typing: true })).toBe(false);
    expect(barVisible({ hideBarNav: false, typing: false })).toBe(true);
  });
  it("a keyboard belief no longer hides it (0.8.3): only typing, a focus fact, does", () => {
    // The latch: keyboardOpen froze true on a Galaxy A34 and the bar was
    // gone for the session. The old parameter is now ignored outright.
    expect(barVisible({ hideBarNav: false, keyboardOpen: true })).toBe(true);
  });
});
