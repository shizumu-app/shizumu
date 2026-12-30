// Choosing a continuous trail that has its document already: the page's words
// go into it. The copy the page was loaded with was asked whether anything is
// written, and typing never updates that copy: a page opened blank and written
// on for an hour read as blank, and was deleted (review of 1.1, 2026-12-29).
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { tick } from "svelte";
import { render, cleanupAll } from "../../lib/ui/test-helper.js";
import { getLocalDateStr } from "../../lib/utils.js";

const store = vi.hoisted(() => ({ rows: {}, trails: [], log: [], failSave: false }));
vi.mock("../../lib/api.js", async (importOriginal) => {
  const real = await importOriginal();
  const out = {};
  for (const [k, v] of Object.entries(real)) out[k] = typeof v === "function" ? vi.fn(() => Promise.resolve(null)) : v;
  const res = (id) => ({ page: { ...store.rows[id] }, lines: [], session_markers: [] });
  out.getOrCreateToday = vi.fn(async () => res("p"));
  out.getPins = vi.fn(async () => []);
  out.getLineages = vi.fn(async () => store.trails);
  out.getFocusesForDate = vi.fn(async () => (store.rows.p ? [{ ...store.rows.p }] : []));
  out.getBacklinksForPage = vi.fn(async () => []);
  out.getPageCountForDate = vi.fn(async () => 1);
  out.getCanonicalTrailPage = vi.fn(async () => res("book"));
  out.savePageContent = vi.fn(async (id, json) => {
    if (store.failSave) throw new Error("disk full");
    if (store.rows[id]) store.rows[id].content_json = json;
    return null;
  });
  out.deleteFocus = vi.fn(async (id) => { store.log.push(["delete", store.rows[id]?.content_json ?? ""]); delete store.rows[id]; });
  out.appendPageToCanonical = vi.fn(async (id) => { store.log.push(["append", store.rows[id]?.content_json ?? ""]); return res("book"); });
  return out;
});
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import Page from "../Page.svelte";

vi.setConfig({ testTimeout: 30000 });
const today = getLocalDateStr();
const doc = (t) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", ...(t ? { content: [{ type: "text", text: t }] } : {}) }] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const row = (id, over) => ({ id, date: today, page_number: 1, lineage_id: null, is_open: true, what_matters_now: "", created_at: `${today}T08:00:00Z`, ...over });

beforeEach(() => {
  store.log.length = 0;
  store.failSave = false;
  store.trails = [{ id: "bookT", name: "the harbour book", mode: "continuous", parent_id: null }];
  store.rows = {
    p: row("p", { content_json: null }),
    book: row("book", { date: "2026-01-01", lineage_id: "bookT", content_json: doc("chapter one") }),
  };
});
afterEach(cleanupAll);

async function writeThenChoose(start, typed, pause) {
  store.rows.p.content_json = start;
  const { target } = render(Page, {});
  for (let i = 0; i < 300 && !target.querySelector(".ProseMirror"); i++) { await wait(10); await tick(); }
  await wait(300);
  const { editor } = target.querySelector(".ProseMirror");
  if (typed) editor.commands.insertContentAt(editor.state.doc.content.size - 1, typed);
  await wait(pause);
  if (store.failNext) { store.failSave = true; store.failNext = false; }
  target.querySelector(".lineage-selector .trigger-chip").click();
  await tick(); await wait(50);
  [...document.querySelectorAll(".lineage-option")].find((b) => b.textContent.includes("harbour")).click();
  await wait(700);
  return target;
}

describe("a page put on a continuous trail that has its document", () => {
  it("opened blank and written on, is joined to it and not deleted", async () => {
    await writeThenChoose(null, "an hour of writing", 1500);
    expect(store.log.map(([what]) => what)).toEqual(["append"]);
    expect(store.log[0][1]).toContain("an hour of writing");
  });

  it("takes along the words typed a moment before", async () => {
    await writeThenChoose(doc("start "), "the last sentence", 0);
    expect(store.log.map(([what]) => what)).toEqual(["append"]);
    expect(store.log[0][1]).toContain("the last sentence");
  });

  it("stays where it is when its words cannot be stored", async () => {
    store.failNext = true;
    const target = await writeThenChoose(doc("start "), "not stored yet", 0);
    // Nothing is joined or deleted: the stored copy lacks what is on screen.
    expect(store.log).toEqual([]);
    expect(target.querySelector(".ProseMirror").textContent).toContain("not stored yet");
  });

  it("holding only a pointer, is joined and not deleted", async () => {
    await writeThenChoose(null, { type: "pinRef", attrs: { pinId: "x", labelSnapshot: "the letter" } }, 1500);
    expect(store.log.map(([what]) => what)).toEqual(["append"]);
  });

  it("left blank, gives way to the trail's page", async () => {
    await writeThenChoose(null, "", 0);
    expect(store.log.map(([what]) => what)).toEqual(["delete"]);
  });
});
