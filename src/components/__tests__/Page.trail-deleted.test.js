// Deleting the open page's trail is done once, by the backend: it moves the
// pages and the pins. The page then took itself off its trail as well, so
// its pins left the parent they had been moved up to, and "move pages to"
// took this page off the trail it had just been moved to (found on two
// laptops, 2026-12-27).
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { tick } from "svelte";
import { render, cleanupAll } from "../../lib/ui/test-helper.js";
import { getLocalDateStr } from "../../lib/utils.js";

const store = vi.hoisted(() => ({ page: null, trails: [] }));

vi.mock("../../lib/api.js", async (importOriginal) => {
  const real = await importOriginal();
  const out = {};
  for (const [k, v] of Object.entries(real)) out[k] = typeof v === "function" ? vi.fn(() => Promise.resolve(null)) : v;
  out.getOrCreateToday = vi.fn(() => Promise.resolve({ page: store.page, lines: [], session_markers: [] }));
  out.getPins = vi.fn(() => Promise.resolve([]));
  out.getLineages = vi.fn(() => Promise.resolve(store.trails));
  out.getFocusesForDate = vi.fn(() => Promise.resolve([{ ...store.page }]));
  out.getContinuousCanonicalsForDate = vi.fn(() => Promise.resolve([]));
  out.getBacklinksForPage = vi.fn(() => Promise.resolve([]));
  out.getPageCountForDate = vi.fn(() => Promise.resolve(1));
  const gone = (id) => { store.trails = store.trails.filter((t) => t.id !== id); };
  out.deleteLineage = vi.fn((id) => { gone(id); return Promise.resolve(null); });
  out.foldLineage = vi.fn((id) => { gone(id); return Promise.resolve({ pages_moved: 1, pins_moved: 0 }); });
  return out;
});
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import * as api from "../../lib/api.js";
import Page from "../Page.svelte";

vi.setConfig({ testTimeout: 30000 });
const today = getLocalDateStr();
const trail = (id, name, mode = "discrete") => ({ id, name, mode, parent_id: null });

beforeEach(() => {
  vi.clearAllMocks();
  store.trails = [trail("ferry", "night ferry"), trail("letters", "letters home"), trail("book", "the harbour book", "continuous")];
  store.page = {
    id: "p", date: today, page_number: 1, lineage_id: "ferry", is_open: true, what_matters_now: "",
    created_at: `${today}T08:00:00Z`,
    content_json: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "the boat leaves at ten" }] }] }),
  };
});
afterEach(cleanupAll);

async function until(predicate, what) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
    await tick();
  }
  throw new Error(`timed out waiting for: ${what}`);
}

/** The page on `name`, with that trail's delete question open. */
async function askToDelete(name) {
  const { target } = render(Page, {});
  const chip = () => target.querySelector(".lineage-selector .trigger-chip")?.textContent ?? "";
  await until(() => chip().includes(name), `the page on ${name}`);
  window.dispatchEvent(new CustomEvent("shizumu:manage-trail", { detail: { action: "delete" } }));
  await until(() => target.querySelector(".delete-confirm"), "the question");
  return { target, chip };
}
const offered = (target) => [...target.querySelectorAll(".move-target-option")].map((b) => b.textContent.trim());

describe("the open page's trail is deleted", () => {
  it("leaves the page and its pins where the backend put them", async () => {
    const { target, chip } = await askToDelete("night ferry");
    target.querySelector(".delete-confirm").click();
    await until(() => chip() && !chip().includes("night ferry"), "the page off the trail");
    expect(api.deleteLineage).toHaveBeenCalledWith("ferry", null);
    expect(api.setFocusLineage).not.toHaveBeenCalled();
  });

  it("follows its pages to the trail they were moved to", async () => {
    const { target, chip } = await askToDelete("night ferry");
    target.querySelector('input[value="move"]').click();
    await until(() => offered(target).length, "the trails");
    // A continuous trail is one document: pages moved in could not be reached.
    expect(offered(target)).toEqual(["letters home"]);
    target.querySelector(".move-target-option").click();
    await tick();
    target.querySelector(".delete-confirm").click();
    await until(() => chip().includes("letters home"), "the page on the other trail");
    expect(api.deleteLineage).toHaveBeenCalledWith("ferry", "letters");
    expect(api.setFocusLineage).not.toHaveBeenCalled();
  });

  it("lets go of a continuous trail as well", async () => {
    store.page = { ...store.page, lineage_id: "book" };
    const { target, chip } = await askToDelete("the harbour book");
    target.querySelector(".delete-confirm").click();
    await until(() => chip() && !chip().includes("the harbour book"), "the page off the trail");
    expect(target.textContent).not.toContain("can't unlink");
  });
});
