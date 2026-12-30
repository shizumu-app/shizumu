import { describe, it, expect } from "vitest";
import { accelFromKey, accelLabel } from "./shortcut-accel.js";

describe("recording a shortcut", () => {
  it("modifiers and a key make an accelerator, by the key's position", () => {
    expect(accelFromKey({ key: "J", code: "KeyJ", ctrlKey: true, altKey: true })).toEqual({ accel: "ctrl+alt+j" });
    expect(accelFromKey({ key: "W", code: "KeyW", metaKey: true, shiftKey: true })).toEqual({ accel: "super+shift+w" });
    expect(accelFromKey({ key: "!", code: "Digit1", ctrlKey: true, shiftKey: true })).toEqual({ accel: "ctrl+shift+1" });
  });

  it("waits while only modifiers are down", () => {
    expect(accelFromKey({ key: "Control", code: "ControlLeft", ctrlKey: true })).toEqual({ wait: true });
  });

  it("refuses a bare key, which would be taken from every other app", () => {
    expect(accelFromKey({ key: "j", code: "KeyJ" }).refuse).toMatch(/ctrl, alt or super/);
  });
});

describe("the row's words", () => {
  it("spells the keys out, and says off", () => {
    expect(accelLabel("super+shift+w")).toBe("super shift w");
    expect(accelLabel("off")).toBe("off");
  });

  // WebKitGTK gives a Super press as its own key and never sets metaKey after
  // it (27 Dec): super+shift+w was kept as shift+w, taking every capital W.
  it("a super key held is part of the shortcut when the event does not say so", () => {
    const w = { key: "W", code: "KeyW", shiftKey: true, metaKey: false };
    expect(accelFromKey(w, { superHeld: true })).toEqual({ accel: "super+shift+w" });
    expect(accelFromKey({ key: "k", code: "KeyK" }, { superHeld: true })).toEqual({ accel: "super+k" });
    expect(accelFromKey({ key: "k", code: "KeyK", metaKey: true }, { superHeld: true })).toEqual({ accel: "super+k" });
  });

  it("shift alone is not enough for a key that types, and is for one that does not", () => {
    expect(accelFromKey({ key: "W", code: "KeyW", shiftKey: true }).refuse).toMatch(/add ctrl, alt or super/);
    expect(accelFromKey({ key: "F9", code: "F9", shiftKey: true })).toEqual({ accel: "shift+f9" });
  });
});
