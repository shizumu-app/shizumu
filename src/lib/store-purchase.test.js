import { describe, it, expect } from "vitest";
import { purchasePromptsAllowed, deviceLimitMessage, hostedRelayDescription } from "./store-purchase.js";

const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  ipad: "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  // desktop-class iPadOS WebView: byte-identical to a Mac, told apart only by touch points
  macLike: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
  android: "Mozilla/5.0 (Linux; Android 15; SM-A165F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
  linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
};

describe("purchasePromptsAllowed", () => {
  // App Store rule 3.1.1: an iOS or iPadOS app may not link out to buy, nor
  // unlock features with its own license keys.
  it("refuses on an iPhone", () => {
    expect(purchasePromptsAllowed({ userAgent: UA.iphone, maxTouchPoints: 5 })).toBe(false);
  });
  it("refuses on an iPad that says iPad", () => {
    expect(purchasePromptsAllowed({ userAgent: UA.ipad, maxTouchPoints: 5 })).toBe(false);
  });
  it("refuses on an iPad that reports a Mac user agent, by its touch points", () => {
    expect(purchasePromptsAllowed({ userAgent: UA.macLike, maxTouchPoints: 5 })).toBe(false);
  });
  it("allows on a real Mac, which has no touch points", () => {
    expect(purchasePromptsAllowed({ userAgent: UA.macLike, maxTouchPoints: 0 })).toBe(true);
  });
  it("allows on Android, Linux and Windows", () => {
    expect(purchasePromptsAllowed({ userAgent: UA.android, maxTouchPoints: 5 })).toBe(true);
    expect(purchasePromptsAllowed({ userAgent: UA.linux, maxTouchPoints: 0 })).toBe(true);
    expect(purchasePromptsAllowed({ userAgent: UA.windows, maxTouchPoints: 10 })).toBe(true);
  });
  it("allows when nothing is known (no navigator, as in tests and SSR)", () => {
    expect(purchasePromptsAllowed({})).toBe(true);
    expect(purchasePromptsAllowed()).toBe(true);
  });
});

describe("words that depend on it", () => {
  it("the device-limit message asks for an upgrade only where buying is allowed", () => {
    expect(deviceLimitMessage(true)).toMatch(/upgrade/);
    expect(deviceLimitMessage(false)).not.toMatch(/upgrade|buy|pric/i);
    expect(deviceLimitMessage(false)).toMatch(/main device and a second one/);
  });
  it("the hosted relay description mentions upgrading only where buying is allowed", () => {
    expect(hostedRelayDescription(true)).toMatch(/upgrade later/);
    expect(hostedRelayDescription(false)).not.toMatch(/upgrade|buy|pric/i);
    expect(hostedRelayDescription(false)).toMatch(/end-to-end encrypted/);
  });
});
