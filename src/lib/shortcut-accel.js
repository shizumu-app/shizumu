// shortcut-accel.js — the key a writer presses, as the accelerator the
// global-shortcut plugin registers (0.8.3, story desktop-shortcut-setting).
// Pure: Settings records a keydown and asks this what it means.

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "Super", "OS", "AltGraph", "Hyper"]);

/**
 * @param {{ key: string, code?: string, ctrlKey?: boolean, altKey?: boolean, shiftKey?: boolean, metaKey?: boolean }} e
 * @returns {{ accel: string } | { wait: true } | { refuse: string }}
 *   wait: only modifiers so far; refuse: a key alone, which would steal it
 *   from every other app.
 */
export function accelFromKey(e) {
  if (!e || MODIFIER_KEYS.has(e.key)) return { wait: true };
  const mods = [];
  if (e.metaKey) mods.push("super");
  if (e.ctrlKey) mods.push("ctrl");
  if (e.altKey) mods.push("alt");
  if (e.shiftKey) mods.push("shift");
  const key = keyName(e);
  if (!key) return { refuse: "that key cannot be a shortcut." };
  if (mods.length === 0) return { refuse: "add ctrl, alt or super, so the key still works everywhere else." };
  return { accel: [...mods, key].join("+") };
}

function keyName(e) {
  const code = e.code || "";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code.toLowerCase();
  const named = { Space: "space", Enter: "enter", Tab: "tab", Backquote: "`", Minus: "-", Equal: "=", Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backslash: "\\" };
  if (named[code]) return named[code];
  const k = (e.key || "").toLowerCase();
  return /^[a-z0-9]$/.test(k) ? k : null;
}

/** How the row shows an accelerator: "super+shift+w" → "super shift w". */
export function accelLabel(accel) {
  if (!accel || accel === "off") return "off";
  return accel.split("+").join(" ");
}
