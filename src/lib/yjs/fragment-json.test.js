import { describe, it, expect } from "vitest";
import * as Y from "yjs";
import { fragmentJSON } from "./fragment-json.js";
import { XML_FRAGMENT_KEY, createDoc } from "./page-doc.js";

describe("fragmentJSON", () => {
  it("reads an element no schema knows, with its attrs and text", () => {
    const ydoc = new Y.Doc();
    const sketch = new Y.XmlElement("sketch");
    sketch.setAttribute("strokes", 3);
    const p = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    text.insert(0, "a drawn arrow", { glow: {} });
    p.insert(0, [text]);
    sketch.insert(0, [p]);
    ydoc.get(XML_FRAGMENT_KEY, Y.XmlFragment).insert(0, [sketch]);
    const json = fragmentJSON(ydoc);
    expect(json.type).toBe("doc");
    expect(json.content[0]).toEqual(expect.objectContaining({ type: "sketch", attrs: { strokes: 3 } }));
    const leaf = json.content[0].content[0].content[0];
    expect(leaf.text).toBe("a drawn arrow");
    expect(leaf.marks[0].type).toBe("glow");
  });
  // A fresh or absent Y doc holds no document: there is nothing to judge,
  // and the caller binds it as before.
  it("is null for a fresh doc and for none", () => {
    expect(fragmentJSON(createDoc())).toBeNull();
    expect(fragmentJSON(null)).toBeNull();
  });
});
