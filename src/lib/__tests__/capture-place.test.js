import { describe, it, expect, vi } from "vitest";
import { placeCapture } from "../capture-place.js";

const line = (text) => ({ type: "paragraph", content: [{ type: "text", text }] });

describe("placeCapture", () => {
  it("adds the line to today's page when it can take it", async () => {
    const append = vi.fn(async (nodes) => nodes.length);
    const newPageWith = vi.fn(async () => true);
    expect(await placeCapture("call the bank", { writable: true, append, newPageWith })).toBe("today");
    expect(append).toHaveBeenCalledWith([line("call the bank")]);
    expect(newPageWith).not.toHaveBeenCalled();
  });

  // The review's case: today's page is one a newer version made, so it is
  // read-only here, and the capture used to end in a console.warn.
  it("puts the line on a new page today when today's page is read-only", async () => {
    const append = vi.fn(async () => 1);
    const newPageWith = vi.fn(async () => true);
    expect(await placeCapture("call the bank\nthen the landlord", { writable: false, append, newPageWith })).toBe("new-page");
    expect(append).not.toHaveBeenCalled();
    expect(newPageWith).toHaveBeenCalledWith({ type: "doc", content: [line("call the bank"), line("then the landlord")] });
  });

  // applyWhenReady gave up after its tries: the editor never came up.
  it("puts the line on a new page when today's editor never took it", async () => {
    const newPageWith = vi.fn(async () => true);
    expect(await placeCapture("x", { writable: true, append: async () => null, newPageWith })).toBe("new-page");
    expect(newPageWith).toHaveBeenCalledWith({ type: "doc", content: [line("x")] });
  });

  it("puts the line on a new page when appending throws", async () => {
    const newPageWith = vi.fn(async () => true);
    const append = async () => { throw new Error("editor gone"); };
    expect(await placeCapture("x", { writable: true, append, newPageWith })).toBe("new-page");
  });

  it("answers null, and logs the line word for word, when nothing can hold it", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const newPageWith = async () => { throw new Error("db locked"); };
    expect(await placeCapture("the one line", { writable: false, append: async () => 0, newPageWith })).toBeNull();
    expect(err.mock.calls.some((c) => c.join(" ").includes("the one line"))).toBe(true);
    err.mockRestore();
  });

  // Not "nothing happens" by accident: an empty capture has no line to
  // keep, and a new empty page for it would be a page nobody wrote.
  it("makes no page for a capture with no words", async () => {
    const newPageWith = vi.fn(async () => true);
    expect(await placeCapture("  \n ", { writable: false, append: async () => 1, newPageWith })).toBeNull();
    expect(newPageWith).not.toHaveBeenCalled();
  });
});
