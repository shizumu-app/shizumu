import { describe, it, expect } from "vitest";
import { intentFor, captureNodes, linkFor, applyWhenReady } from "./desktop-actions.js";

describe("what a launch's action means for the page", () => {
  it("opens today, a new page, a page or a pin", () => {
    expect(intentFor({ kind: "today" })).toEqual({ open: "today" });
    expect(intentFor({ kind: "new-page" })).toEqual({ open: "new" });
    expect(intentFor({ kind: "page", value: "p1" })).toEqual({ open: "page", id: "p1" });
    expect(intentFor({ kind: "pin", value: "n1" })).toEqual({ open: "pin", id: "n1" });
  });

  it("adds a capture to today's page, and attaches a file", () => {
    expect(intentFor({ kind: "capture", value: "buy stamps" })).toEqual({ capture: "buy stamps" });
    expect(intentFor({ kind: "file", value: "/home/a/menu.pdf" })).toEqual({ attach: "/home/a/menu.pdf" });
  });

  it("leaves the window's own actions to Rust, and says why it ignores the rest", () => {
    // Not a silent nothing: each ignore names its reason, so a caller can
    // log it and a test can tell a deliberate skip from a dropped action.
    expect(intentFor({ kind: "toggle" })).toEqual({ ignore: "the window's own" });
    expect(intentFor({ kind: "unknown", value: "--frob" })).toEqual({ ignore: "not understood: --frob" });
    expect(intentFor({ kind: "page", value: "" })).toEqual({ ignore: "a page link with no id" });
    expect(intentFor({ kind: "capture", value: "  " })).toEqual({ ignore: "nothing to capture" });
    expect(intentFor(null)).toEqual({ ignore: "no such action: undefined" });
  });
});

describe("a capture's paragraphs", () => {
  it("one paragraph per line, blank lines dropped", () => {
    expect(captureNodes("call mum\n\nbuy stamps  ")).toEqual([
      { type: "paragraph", content: [{ type: "text", text: "call mum" }] },
      { type: "paragraph", content: [{ type: "text", text: "buy stamps" }] },
    ]);
  });
});

describe("copy link", () => {
  it("names a page or a pin as a shizumu:// link", () => {
    expect(linkFor("page", "p-1")).toBe("shizumu://page/p-1");
    expect(linkFor("pin", "n_2")).toBe("shizumu://pin/n_2");
    expect(linkFor("trail", "t")).toBeNull();
  });
});

describe("applyWhenReady", () => {
  const noWait = async () => {};
  it("tries again until the editor takes the lines, and answers what it took", async () => {
    // S125.145 on the A16 (2026-11-24): a capture sent while memory was
    // open reached a page whose editor was still mounting, appendNodesToDoc
    // answered 0, and the line was lost.
    const answers = [undefined, 0, 0, 1];
    let calls = 0;
    const got = await applyWhenReady(() => answers[calls++], { wait: noWait });
    expect(got).toBe(1);
    expect(calls).toBe(4);
  });
  it("gives up after its tries and answers null, so the caller can say so", async () => {
    let calls = 0;
    const got = await applyWhenReady(() => { calls++; return 0; }, { tries: 5, wait: noWait });
    expect(got).toBeNull();
    expect(calls).toBe(5);
  });
});
