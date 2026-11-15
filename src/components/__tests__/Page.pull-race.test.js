// A sync pull's re-read of the open page must not put that page back after
// the writer has moved on. followStoredPage reads the page it started on;
// when the read came back after "→ today" had loaded today's page, it set
// the old page again: the laptop showed Monday's page while its page nav
// said today (S3.104-laptop, two-device run 2026-11-14 19:45, the
// screenshot in docs/loom-0.8.3-dogfood.md).
import { describe, it, expect, vi, afterEach } from "vitest";
import { tick } from "svelte";
import { render, cleanupAll } from "../../lib/ui/test-helper.js";

const s = vi.hoisted(() => ({ pages: {}, hold: null }));

vi.mock("../../lib/api.js", async (importOriginal) => {
  const real = await importOriginal();
  const out = {};
  for (const [k, v] of Object.entries(real)) {
    out[k] = typeof v === "function" ? vi.fn(() => Promise.resolve(null)) : v;
  }
  const answer = (id) => (s.pages[id] ? { page: s.pages[id], lines: [], session_markers: [] } : null);
  out.getPage = vi.fn((date, n, pid) => {
    const id = pid ?? Object.values(s.pages).find((p) => p.date === date && p.page_number === n)?.id;
    // A read of a held page waits until the test lets it go.
    if (s.hold && s.hold.id === id) { const h = s.hold; s.hold = null; return h.promise.then(() => answer(id)); }
    return Promise.resolve(answer(id));
  });
  out.getPins = vi.fn(() => Promise.resolve([]));
  out.getLineages = vi.fn(() => Promise.resolve([]));
  out.getFocusesForDate = vi.fn((date) => Promise.resolve(Object.values(s.pages).filter((p) => p.date === date).map((p) => ({ id: p.id, date: p.date, page_number: p.page_number }))));
  out.getBacklinksForPage = vi.fn(() => Promise.resolve([]));
  out.getPageCountForDate = vi.fn(() => Promise.resolve(1));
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

import Page from "../Page.svelte";

vi.setConfig({ testTimeout: 30000 });
afterEach(() => { cleanupAll(); events.listeners = []; s.pages = {}; s.hold = null; });

async function until(predicate, what) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
    await tick();
  }
  throw new Error(`timed out waiting for: ${what}`);
}
const doc = (t) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: t }] }] });
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

describe("a pull's re-read and a move to another page", () => {
  it("leaves the writer on the page they moved to", async () => {
    const today = ymd(new Date()), monday = ymd(new Date(Date.now() - 12 * 86400000));
    s.pages.m = { id: "m", date: monday, page_number: 1, lineage_id: null, lineage_mode: null, is_open: true, what_matters_now: "monday's page", content_json: doc("written on monday") };
    s.pages.t = { id: "t", date: today, page_number: 1, lineage_id: null, lineage_mode: null, is_open: true, what_matters_now: "tonight's page", content_json: doc("written tonight") };
    const { target } = render(Page, { continueFocus: { page_id: "m", date: monday, page_number: 1 } });
    const text = () => target.querySelector(".ProseMirror")?.textContent || "";
    await until(() => text().includes("written on monday"), "monday's page to open");
    await new Promise((r) => setTimeout(r, 1300)); // the editor's save debounce (Page.pull.test.js)

    // A pull lands; its read of monday's page is slow.
    let release;
    s.hold = { id: "m", promise: new Promise((r) => { release = r; }) };
    const pulls = events.listeners.filter((x) => x.name === "sync-pulled").map((e) => e.handler());

    // Meanwhile the writer presses → today.
    await until(() => target.querySelector(".pn-today, .go-today"), "→ today on an earlier page");
    target.querySelector(".pn-today, .go-today").click();
    await until(() => text().includes("written tonight"), "today's page");

    // Then the pull's read of monday comes back.
    release();
    await Promise.all(pulls);
    for (let i = 0; i < 20; i++) { await new Promise((r) => setTimeout(r, 10)); await tick(); }
    expect(text()).toContain("written tonight");
    expect(text()).not.toContain("written on monday");
  });
});
