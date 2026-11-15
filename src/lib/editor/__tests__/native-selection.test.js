import { describe, it, expect } from "vitest";
import { adoptsNativeSelection } from "../native-selection.js";

describe("adoptsNativeSelection", () => {
  it("takes a long press's word, on an editor that takes typing", () => {
    expect(adoptsNativeSelection({ editable: true, collapsed: false, inside: true })).toBe(true);
  });
  it("leaves a tap's caret to ProseMirror, a read-only page alone, and a selection outside the editor where it is", () => {
    // Each false is the editor doing what it did before: a caret placed by a
    // tap, a page that takes no typing, a selection in another field.
    expect(adoptsNativeSelection({ editable: true, collapsed: true, inside: true })).toBe(false);
    expect(adoptsNativeSelection({ editable: false, collapsed: false, inside: true })).toBe(false);
    expect(adoptsNativeSelection({ editable: true, collapsed: false, inside: false })).toBe(false);
  });
});
