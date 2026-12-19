import { describe, expect, it } from "vitest";
import { deleteAccountShows, deleteAccountWords } from "./delete-account.js";

const HOSTED = "https://relay.shizumu.app";
const ON_HOSTED = { configured: true, revoked: false, relay_url: HOSTED };

describe("delete account, one wording for the phone and the desktop", () => {
  it("is offered on the hosted relay to a device still on its account", () => {
    expect(deleteAccountShows(ON_HOSTED, HOSTED)).toBe(true);
    expect(deleteAccountShows({ ...ON_HOSTED, relay_url: `${HOSTED}/` }, HOSTED)).toBe(true);
  });

  it("is withheld where the device cannot delete an account", () => {
    // Not "nothing happens": off an account there is nothing to delete, a
    // revoked device's signature is refused, and a self-hosted relay answers
    // endpoint_disabled, so the control would only fail.
    expect(deleteAccountShows(null, HOSTED)).toBe(false);
    expect(deleteAccountShows({ ...ON_HOSTED, configured: false }, HOSTED)).toBe(false);
    expect(deleteAccountShows({ ...ON_HOSTED, revoked: true }, HOSTED)).toBe(false);
    expect(deleteAccountShows({ ...ON_HOSTED, relay_url: "https://sync.example.org" }, HOSTED)).toBe(false);
  });

  it("names the device the writing stays on", () => {
    expect(deleteAccountWords({ here: "this computer" }).note).toContain("your writing stays on this computer");
    expect(deleteAccountWords().note).toContain("your writing stays on this phone");
    expect(deleteAccountWords({ failed: true, here: "this computer" }).note).toContain(
      "try again when this computer is online",
    );
  });

  it("says a paid plan stops renewing, and what to do when the relay could not stop it", () => {
    expect(deleteAccountWords().note).toContain("a paid plan on the account stops renewing");
    const after = deleteAccountWords({ byHand: 2 });
    expect(after.note).toContain("hello@shizumu.app");
    // Not "nothing happens": the account is already gone, so there is no
    // second destructive control to offer.
    expect(after.confirm).toBeNull();
  });

  it("follows the voice rules: lowercase, no exclamation, no em-dash", () => {
    const all = [
      deleteAccountWords(),
      deleteAccountWords({ failed: true }),
      deleteAccountWords({ byHand: 1 }),
      deleteAccountWords({ here: "this computer" }),
    ].flatMap((w) => [w.note, w.stay, w.confirm ?? ""]);
    for (const s of all) {
      expect(s).toBe(s.toLowerCase());
      expect(s).not.toMatch(/[!—]/);
    }
  });
});
