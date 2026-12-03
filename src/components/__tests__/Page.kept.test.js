// The desktop page, when a newer build's copy is pulled over typing it has
// not saved yet. EditorCore lets the pull win and keeps the typing on this
// device (kept-unsaved.js), reporting it on onFormatGuard as `kept`; the
// page used to read the guard off that report and drop `kept`, so typing
// over a newer copy looked like typing that vanished. kept-offer.js decides
// the line; this is the page's half: it says it, and the choice puts the
// words on a new page today.
import { describe, it, expect, vi, afterEach } from "vitest";
import { tick } from "svelte";
import { render, cleanupAll } from "../../lib/ui/test-helper.js";

const stored = vi.hoisted(() => ({ page: null }));

vi.mock("../../lib/api.js", async (importOriginal) => {
  const real = await importOriginal();
  const out = {};
  for (const [k, v] of Object.entries(real)) {
    out[k] = typeof v === "function" ? vi.fn(() => Promise.resolve(null)) : v;
  }
  out.getOrCreateToday = vi.fn(() => Promise.resolve({ page: stored.page, lines: [], session_markers: [] }));
  out.getPage = vi.fn(() => Promise.resolve(stored.page ? { page: stored.page, lines: [], session_markers: [] } : null));
  out.createNewPage = vi.fn((date) => Promise.resolve({ page: { id: "fresh", date, page_number: 2, lineage_id: null, lineage_mode: null, is_open: true, what_matters_now: "", content_json: null }, lines: [], session_markers: [] }));
  out.getPins = vi.fn(() => Promise.resolve([]));
  out.getLineages = vi.fn(() => Promise.resolve([]));
  out.getFocusesForDate = vi.fn(() => Promise.resolve([]));
  out.getBacklinksForPage = vi.fn(() => Promise.resolve([]));
  out.getPageCountForDate = vi.fn(() => Promise.resolve(2));
  return out;
});

const events = vi.hoisted(() => ({ listeners: [] }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name, handler) => {
    const entry = { name, handler };
    events.listeners.push(entry);
    return Promise.resolve(() => { events.listeners = events.listeners.filter((e) => e !== entry); });
  }),
}));
async function pull() {
  for (const e of events.listeners.filter((x) => x.name === "sync-pulled")) await e.handler();
}

import Page from "../Page.svelte";
import { createNewPage, savePageContent } from "../../lib/api.js";

vi.setConfig({ testTimeout: 30000 });
afterEach(() => { cleanupAll(); events.listeners = []; try { localStorage.clear(); } catch {} });

async function until(predicate, what) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
    await tick();
  }
  throw new Error(`timed out waiting for: ${what}`);
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const para = (text) => ({ type: "paragraph", content: [{ type: "text", text }] });
const content = (...nodes) => JSON.stringify({ type: "doc", content: nodes });

describe("Page — typing a newer version's copy arrived over", () => {
  it("says it is kept, and copies it to a new page today", async () => {
    stored.page = { id: "today-row", date: today(), page_number: 1, lineage_id: null, lineage_mode: null,
      is_open: true, what_matters_now: "the move", content_json: content(para("the plan")) };
    const { target } = render(Page);
    await until(() => target.querySelector(".ProseMirror")?.editor, "the editor to mount");
    // The load's own normalising save, out of the way (Page.pull.test.js).
    await new Promise((r) => setTimeout(r, 1300));
    savePageContent.mockClear();

    const editor = target.querySelector(".ProseMirror").editor;
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, " and a line typed here");
    // Inside the save's one second, a newer build's copy is pulled.
    stored.page = { ...stored.page, content_json: content(para("the plan"), { type: "sketch", content: [para("an arrow")] }) };
    await pull();

    await until(() => target.querySelector('.earlier-mark[data-mark="kept"]'), "the kept line");
    const line = target.querySelector('.earlier-mark[data-mark="kept"]');
    expect(line.querySelector("span").textContent.trim())
      .toBe("what you typed just before is kept on this device, not saved over the newer copy.");
    // The newer copy was not written over.
    expect(savePageContent.mock.calls.some(([id]) => id === "today-row")).toBe(false);

    line.querySelector('[data-choice="kept"]').click();
    await until(() => savePageContent.mock.calls.some(([id]) => id === "fresh"), "the new page's save");
    expect(createNewPage).toHaveBeenCalledWith(today());
    const [, json] = savePageContent.mock.calls.find(([id]) => id === "fresh");
    expect(json).toContain("and a line typed here");
    // Still not over the newer copy.
    expect(savePageContent.mock.calls.some(([id]) => id === "today-row")).toBe(false);
  });
});
