import { describe, it, expect } from "vitest";
import { droppedFilesPlan, attachmentNode, READONLY_DROP_NOTE, droppedPaths, droppedUriText, pastedFilesWay, nativeDropPoint } from "./dropped-files.js";

const pdf = { name: "timetable.pdf", type: "application/pdf" };
const png = { name: "map.png", type: "image/png" };
const memo = { name: "memo.m4a", type: "audio/mp4" };

describe("files dropped on the page", () => {
  it("every file becomes a block, an image as an image, in the order they came", () => {
    // The J7 finding: a dropped PDF did nothing; only images were taken.
    expect(droppedFilesPlan([pdf, png, memo]).items.map((i) => [i.kind, i.filename])).toEqual([
      ["file", "timetable.pdf"], ["image", "map.png"], ["file", "memo.m4a"],
    ]);
  });

  it("a page that cannot be written takes nothing and says why", () => {
    expect(droppedFilesPlan([pdf], { readonly: true })).toEqual({ refuse: READONLY_DROP_NOTE });
  });

  it("a drag with no files is not this module's: the editor handles it", () => {
    // Null, not an empty plan: a text drag must go on to the editor's own
    // drop handling, which an empty list of items would swallow.
    expect(droppedFilesPlan([])).toBeNull();
    expect(droppedFilesPlan(null)).toBeNull();
  });

  it("a nameless file still has a name", () => {
    expect(droppedFilesPlan([{ name: "", type: "" }]).items[0].filename).toBe("dropped file");
  });
});

describe("the node it becomes", () => {
  const att = { blob_hash: "h", filename: "f.pdf", mime_type: "application/pdf", size_bytes: 3, sync: true, created_at: "t" };
  it("a file block, and an image drawn as a block", () => {
    expect(attachmentNode(att, "file").attrs).not.toHaveProperty("display");
    expect(attachmentNode(att, "image").attrs.display).toBe("block");
    expect(attachmentNode(att, "file").type).toBe("attachment");
  });
});

describe("droppedPaths", () => {
  // A file dragged from a file manager onto the laptop's page arrives in
  // WebKitGTK as a uri list with no File in dataTransfer.files, so the
  // editor typed the file:// link as text (owner, 2026-11-15, a PDF from
  // /run/media/...).
  it("reads the local paths of a uri list, decoded, one per file", () => {
    expect(droppedPaths("file:///run/media/k/4d94/topic_modeling/book/COURSE_BOOK.pdf\r\nfile:///home/k/a%20b.png\r\n"))
      .toEqual(["/run/media/k/4d94/topic_modeling/book/COURSE_BOOK.pdf", "/home/k/a b.png"]);
  });
  it("leaves a web link, a comment line and nothing at all to the editor's own handling", () => {
    // Empty is right for each: none of them is a file on this machine.
    expect(droppedPaths("https://example.com/a.pdf")).toEqual([]);
    expect(droppedPaths("# a comment\r\n")).toEqual([]);
    expect(droppedPaths("")).toEqual([]);
    expect(droppedPaths(undefined)).toEqual([]);
  });
});

describe("droppedUriText", () => {
  const dt = (data) => ({ getData: (t) => data[t] ?? "" });
  it("reads the uri list, or the plain text when the WebView gives no list", () => {
    expect(droppedUriText(dt({ "text/uri-list": "file:///a.pdf", "text/plain": "x" }))).toBe("file:///a.pdf");
    expect(droppedPaths(droppedUriText(dt({ "text/plain": "file:///run/media/k/COURSE_BOOK.pdf" })))).toEqual(["/run/media/k/COURSE_BOOK.pdf"]);
  });
  it("finds the file links in the drop's HTML when WebKitGTK hands the uri list over empty", () => {
    // The release build's drop (2026-11-15): types text/uri-list and
    // text/html, getData("text/uri-list") and "text/plain" both "".
    const html = '<meta charset="utf-8"><a href="file:///run/media/k/topic_modeling/book/COURSE_BOOK.pdf">file:///run/media/k/topic_modeling/book/COURSE_BOOK.pdf</a><a href="file:///home/k/a%20b.png">x</a>';
    expect(droppedPaths(droppedUriText(dt({ "text/uri-list": "", "text/html": html }))))
      .toEqual(["/run/media/k/topic_modeling/book/COURSE_BOOK.pdf", "/home/k/a b.png"]);
    // A dragged web link's HTML holds no file: nothing to attach.
    expect(droppedPaths(droppedUriText(dt({ "text/html": '<a href="https://example.com">x</a>' })))).toEqual([]);
  });
  it("gives a dragged sentence nothing to attach, and survives a transfer that throws", () => {
    // Empty paths: ordinary text drags go on as they always did.
    expect(droppedPaths(droppedUriText(dt({ "text/plain": "the kettle is on" })))).toEqual([]);
    expect(droppedUriText({ getData: () => { throw new Error("protected"); } })).toBe("");
    expect(droppedUriText(null)).toBe("");
  });
});

import { isFileDrag } from "./dropped-files.js";

describe("isFileDrag", () => {
  it("is a file drag when the drag carries a File or a file manager's links", () => {
    expect(isFileDrag(["Files"])).toBe(true);
    expect(isFileDrag(["text/uri-list", "text/html"])).toBe(true);
  });
  it("leaves a text drag to the editor, which moves the text", () => {
    expect(isFileDrag(["text/plain", "text/html"])).toBe(false);
    expect(isFileDrag(null)).toBe(false);
  });
});

describe("files pasted on the page (S124, claim 137)", () => {
  const data = ({ types = [], files = [], items = [], get = {} } = {}) => ({ types, files, items, getData: (t) => get[t] ?? "" });
  it("a file manager's copy whose files the webview hands over is inserted as those files", () => {
    expect(pastedFilesWay(data({ types: ["Files"], files: [pdf] }), { desktop: true })).toEqual({ way: "files" });
  });
  it("file links that are the whole of the paste are its files; a sentence with a link in it stays text", () => {
    const list = "file:///home/a/packing%20list.odt\nfile:///home/a/tides.txt\n";
    expect(pastedFilesWay(data({ types: ["text/uri-list"], get: { "text/uri-list": list } }), { desktop: true }))
      .toEqual({ way: "paths", paths: ["/home/a/packing list.odt", "/home/a/tides.txt"] });
    // A line of words that names a file is writing, not a file to attach.
    expect(pastedFilesWay(data({ types: ["text/plain"], get: { "text/plain": "see file:///home/a/x.pdf for the times" } }), { desktop: true })).toBe(null);
  });
  it("on the desktop app, a paste the webview hands over empty, or naming a file list it left empty, is read from the system", () => {
    // WebKitGTK gives the page nothing for a file manager's copy, as for an image (native-clipboard.js).
    expect(pastedFilesWay(data(), { desktop: true })).toEqual({ way: "native" });
    expect(pastedFilesWay(data({ types: ["text/uri-list"] }), { desktop: true })).toEqual({ way: "native" });
    expect(pastedFilesWay(data({ types: ["x-special/gnome-copied-files"] }), { desktop: true })).toEqual({ way: "native" });
  });
  it("text, an image, or a phone's empty paste are not files: the editor's other paths take them", () => {
    // null is right here: each of these has its own handling further down handlePaste.
    expect(pastedFilesWay(data({ types: ["text/plain"], get: { "text/plain": "hello" } }), { desktop: true })).toBe(null);
    expect(pastedFilesWay(data({ types: ["Files"], files: [png] }), { desktop: true })).toBe(null);
    expect(pastedFilesWay(data(), { desktop: false })).toBe(null);
  });
});

describe("a native drop's point (S124, claim 138)", () => {
  it("is the window's physical pixels in the page's CSS pixels", () => {
    // WebKitGTK hands the page only the first of several dropped files; the
    // native drop has them all, at a physical point the page reads in CSS px.
    expect(nativeDropPoint({ x: 800, y: 300 }, 2)).toEqual({ x: 400, y: 150 });
    expect(nativeDropPoint({ x: 801, y: 301 }, 1)).toEqual({ x: 801, y: 301 });
  });
  it("is none without a point, and a scale of nothing counts as one", () => {
    // null is right: a drop with no point has no line to land in.
    expect(nativeDropPoint(null, 1)).toBe(null);
    expect(nativeDropPoint({ x: 10, y: 20 }, 0)).toEqual({ x: 10, y: 20 });
  });
});
