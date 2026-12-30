// The keys are heard on the "change" button, so it must hold the focus. A Mac's
// web view does not focus a button that is clicked (nor does jsdom's click):
// the row then said "press the keys…" and heard none.
import { describe, it, expect, afterEach, vi } from "vitest";
import { tick } from "svelte";
import { render, cleanupAll } from "../../lib/ui/test-helper.js";

vi.mock("../../lib/responsive.js", async (importOriginal) => ({
  ...(await importOriginal()),
  isPhoneViewport: () => false,
  isCoarsePointer: () => false,
}));
vi.mock("../../lib/api.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getSetting: vi.fn(async () => null),
  setSetting: vi.fn(async () => {}),
  getGlobalShortcut: vi.fn(async () => ({ value: "super+shift+w", reason: null })),
  setGlobalShortcut: vi.fn(async (value) => ({ value, reason: null })),
  captureKeys: vi.fn(async () => {}),
}));

import * as api from "../../lib/api.js";
import Settings from "../Settings.svelte";

afterEach(() => { cleanupAll(); vi.clearAllMocks(); });
const settle = async () => { for (let i = 0; i < 5; i++) { await tick(); await Promise.resolve(); } };

describe("settings — recording a shortcut", () => {
  it("hears the keys pressed after a click, wherever the focus was", async () => {
    const { target } = render(Settings, { currentTone: "cream", onToneChange: () => {}, onDeleteAll: () => {}, onClose: () => {}, initialTab: "writing" });
    await settle();
    const change = [...target.querySelectorAll(".shortcut-btn")].find((b) => b.textContent === "change");
    change.click();
    await settle();
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "j", code: "KeyJ", ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
    await settle();
    expect(api.setGlobalShortcut).toHaveBeenCalledWith("ctrl+alt+j");
  });

  it("keeps a held super key, which linux's web view reports only as its own press", async () => {
    const { target } = render(Settings, { currentTone: "cream", onToneChange: () => {}, onDeleteAll: () => {}, onClose: () => {}, initialTab: "writing" });
    await settle();
    const change = () => [...target.querySelectorAll(".shortcut-btn")].find((b) => /change|press keys/.test(b.textContent));
    const key = (type, init) => document.activeElement.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
    change().click();
    await settle();
    key("keydown", { key: "Super", code: "OSLeft" });
    key("keydown", { key: "Shift", code: "ShiftLeft", shiftKey: true });
    key("keydown", { key: "G", code: "KeyG", shiftKey: true });
    await settle();
    expect(api.setGlobalShortcut).toHaveBeenLastCalledWith("super+shift+g");
    // Let go before the key: it is not part of the next one.
    change().click();
    await settle();
    key("keydown", { key: "Super", code: "OSLeft" });
    key("keyup", { key: "Super", code: "OSLeft" });
    key("keydown", { key: "j", code: "KeyJ", ctrlKey: true });
    await settle();
    expect(api.setGlobalShortcut).toHaveBeenLastCalledWith("ctrl+j");
  });
});
