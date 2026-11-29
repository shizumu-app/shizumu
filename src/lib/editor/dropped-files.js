// dropped-files.js — what files dropped or pasted onto the page become
// (0.8.3, story desktop-file-drop). Until 0.8.3 only an image could be
// dropped: a timetable PDF dropped onto the laptop's page did nothing
// (journey insight J7). Now every file becomes a block where it lands, an
// image as an image and anything else as a file block that opens, several
// in the order they came; on a page that cannot be written, nothing is
// added and the writer is told why.
//
// Pure, for CLAUDE.md's first rule: EditorCore's handleDrop asks this, and
// does only the inserting.

import { isInsertableImage, imageFilename } from "./image-file.js";

export const READONLY_DROP_NOTE = "an earlier day — read only. files go on today's page.";

/**
 * @param {ArrayLike<{ name?: string, type?: string }>|null|undefined} files
 * @param {{ readonly?: boolean }} [opts]
 * @returns {{ refuse: string } | { items: { file: any, kind: "image"|"file", filename: string }[] } | null}
 *   null when nothing was dropped (a text drag), so the editor's own
 *   handling goes on.
 */
export function droppedFilesPlan(files, { readonly = false } = {}) {
  const list = files ? Array.from(files) : [];
  if (list.length === 0) return null;
  if (readonly) return { refuse: READONLY_DROP_NOTE };
  return {
    items: list.map((file) => isInsertableImage(file)
      ? { file, kind: "image", filename: imageFilename(file) }
      : { file, kind: "file", filename: (file?.name || "").trim() || "dropped file" }),
  };
}

/** The attachment node for a stored file (attachment_add / _bytes's row). */
export function attachmentNode(att, kind) {
  return {
    type: "attachment",
    attrs: {
      kind,
      blob_hash: att.blob_hash,
      filename: att.filename,
      mime_type: att.mime_type,
      size_bytes: att.size_bytes,
      sync: att.sync,
      created_at: att.created_at,
      ...(kind === "image" ? { display: "block" } : {}),
    },
  };
}

/** The local paths in a drop's `text/uri-list`. A file dragged from a file
 *  manager onto the laptop's window arrives in WebKitGTK as this list, with
 *  `dataTransfer.files` empty (owner, 2026-11-15: a PDF from /run/media was
 *  typed onto the page as its file:// link). Only file:// entries count; a
 *  web link, a comment line or nothing gives [], and the editor goes on as
 *  for any drag. */
export function droppedPaths(uriList) {
  if (typeof uriList !== "string") return [];
  const out = [];
  for (const raw of uriList.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !/^file:\/\//i.test(line)) continue;
    try {
      const path = decodeURIComponent(new URL(line).pathname);
      if (path) out.push(path);
    } catch { /* not a uri this machine can read */ }
  }
  return out;
}

/** The text a drop's file links can be read from: its uri list, its plain
 *  text, or the file:// links in its HTML. WebKitGTK names text/uri-list
 *  among a file manager's drag's types but hands the page an empty string
 *  for it (and for text/plain); the link survives only in text/html, which
 *  is what ProseMirror pasted as text (owner, 2026-11-15; seen in a
 *  scripted drag onto the release build). droppedPaths keeps only file://
 *  lines, so a dragged sentence or web link is left alone. */
export function droppedUriText(dataTransfer) {
  const get = (t) => { try { return dataTransfer?.getData?.(t) || ""; } catch { return ""; } };
  const direct = get("text/uri-list") || get("text/plain");
  if (direct) return direct;
  const html = get("text/html").replace(/&amp;/g, "&");
  return [...new Set(html.match(/file:\/\/[^\s"'<>]+/gi) ?? [])].join("\n");
}

/**
 * Is this drag carrying files (a File, or a file manager's links)? A drop
 * like that must never reach the webview's own handling, which on the
 * laptop opens the file in the window in place of shizumu (owner,
 * 2026-11-15: a PDF dropped beside the text replaced the app with a PDF
 * reader). main.js refuses it on the window; EditorCore takes it onto the
 * page first.
 * @param {ArrayLike<string>|null|undefined} types  DataTransfer.types
 */
export function isFileDrag(types) {
  const list = types ? Array.from(types) : [];
  return list.includes("Files") || list.includes("text/uri-list");
}

/** The types a file manager's copy is offered as. */
const FILE_LIST_TYPES = ["text/uri-list", "x-special/gnome-copied-files"];

/**
 * What a paste carries as files (0.8.4, story desktop-file-drop claim 137:
 * "copies the packing list in the file manager and pastes it onto the
 * line"). Only the drop was ever built; a file manager's copy pasted onto
 * the page made nothing.
 * - "files": the webview handed over files and one is not an image (an
 *   image alone keeps the image paste's own path);
 * - "paths": the paste is file links and nothing else (a sentence that
 *   names a file stays writing);
 * - "native": on the desktop app, a paste handed over empty, or naming a
 *   file list it left empty, as WebKitGTK does (its drop does the same,
 *   droppedUriText): the system clipboard is read (clipboard_file_paths);
 * - null: not files; the editor's other paste paths take it.
 * @param {{ types?: ArrayLike<string>, files?: ArrayLike<any>, items?: ArrayLike<any>, getData?: (t: string) => string } | null} data
 * @param {{ desktop: boolean }} where
 */
export function pastedFilesWay(data, { desktop }) {
  if (!data) return null;
  const files = data.files ? Array.from(data.files) : [];
  if (files.some((f) => !isInsertableImage(f))) return { way: "files" };
  if (files.length) return null;
  const get = (t) => { try { return data.getData?.(t) || ""; } catch { return ""; } };
  const text = get("text/uri-list") || get("text/plain");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (lines.length && lines.every((l) => /^file:\/\//i.test(l))) return { way: "paths", paths: droppedPaths(text) };
  if (!desktop) return null;
  const types = data.types ? Array.from(data.types) : [];
  const empty = types.length === 0 && files.length === 0 && (!data.items || data.items.length === 0);
  if (empty || (types.some((t) => FILE_LIST_TYPES.includes(t)) && !text)) return { way: "native" };
  return null;
}

/**
 * Where a native drop (Tauri's drag-drop event, its position in physical
 * pixels of the window) lands, in the page's CSS pixels. On Linux the
 * window takes file drops natively (0.8.4): WebKitGTK hands the page only
 * the first file's link of several (claim 138, measured 2026-11-23: three
 * files dropped, one link in text/html, text/uri-list empty).
 * @param {{ x: number, y: number } | null | undefined} position
 * @param {number} devicePixelRatio
 * @returns {{ x: number, y: number } | null}
 */
export function nativeDropPoint(position, devicePixelRatio) {
  if (!position || typeof position.x !== "number" || typeof position.y !== "number") return null;
  const scale = devicePixelRatio > 0 ? devicePixelRatio : 1;
  return { x: Math.round(position.x / scale), y: Math.round(position.y / scale) };
}
