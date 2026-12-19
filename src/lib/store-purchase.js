// May this device show a way to buy, or to unlock with a license key?
//
// App Store rule 3.1.1: an iOS or iPadOS app may not link out to a purchase
// page, nor unlock features with its own license keys. The phone shell never
// shows either. The desktop layout does (sync settings: "redeem", "upgrade to
// every device", "get more space"), and an iPad wider than 768px boots the
// desktop layout, so an App Store reviewer on an iPad could reach them. The
// 1.0.0 review notes had to drop "no purchases" for that reason (2026-12-09).
//
// Why touch points as well as the user agent: a desktop-class iPadOS WebView
// reports a Macintosh user agent with no iPad in it, byte-identical to a Mac
// (see src/shell/platform.js, "THE iPadOS TRAP"). A Mac has no touch points;
// an iPad has five. Android, Linux and Windows are unaffected: their stores
// (or none) allow the link.

/**
 * @param {{userAgent?: string, maxTouchPoints?: number}} [env]
 * @returns {boolean} false on iPhone, iPod and iPad (either user agent)
 */
export function purchasePromptsAllowed({ userAgent = "", maxTouchPoints = 0 } = {}) {
  const ua = typeof userAgent === "string" ? userAgent : "";
  if (/\b(?:iPhone|iPad|iPod)\b/.test(ua)) return false;
  if (/\bMacintosh\b/.test(ua) && Number(maxTouchPoints) > 1) return false;
  return true;
}

/** Read from the running page; true when there is no navigator. */
export function purchasePromptsAllowedHere() {
  if (typeof navigator === "undefined") return true;
  return purchasePromptsAllowed({ userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints });
}

/** What a pairing refused at the device limit says. */
export function deviceLimitMessage(allowed) {
  return allowed
    ? "this account already has a main device and a second one. upgrade to write on every device."
    : "this account already has a main device and a second one.";
}

/** The hosted relay option's one line in sync setup. */
export function hostedRelayDescription(allowed) {
  return allowed
    ? "we run the relay for you. free for your main device and a second one, end-to-end encrypted. upgrade later for every device."
    : "we run the relay for you. free for your main device and a second one, end-to-end encrypted.";
}
