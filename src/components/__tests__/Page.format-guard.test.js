// The desktop page, opened on a page a newer build made. The editor core
// already refuses to save it (EditorCore-format-guard.test.js); this is the
// page's half: it says why in the earlier-day line's place, and it does not
// offer the page, or its focus, for writing.
import { describe, it, expect, vi, afterEach } from "vitest";
import { tick } from "svelte";
import { render, cleanupAll } from "../../lib/ui/test-helper.js";

const backend = vi.hoisted(() => ({ page: null }));

vi.mock("../../lib/api.js", async (importOriginal) => {
  const real = await importOriginal();
  const out = {};
  for (const [k, v] of Object.entries(real)) {
    out[k] = typeof v === "function" ? vi.fn(() => Promise.resolve(null)) : v;
  }
  out.getOrCreateToday = vi.fn(() => Promise.resolve({ page: backend.page, lines: [], session_markers: [] }));
  out.getPins = vi.fn(() => Promise.resolve([]));
  out.getLineages = vi.fn(() => Promise.resolve([]));
  out.getFocusesForDate = vi.fn(() => Promise.resolve([]));
  out.getBacklinksForPage = vi.fn(() => Promise.resolve([]));
  out.getPageCountForDate = vi.fn(() => Promise.resolve(1));
  return out;
});
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import Page from "../Page.svelte";
import { savePageContent } from "../../lib/api.js";

vi.setConfig({ testTimeout: 30000 });
afterEach(() => { cleanupAll(); });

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

const content = (...nodes) => JSON.stringify({ type: "doc", content: nodes });
const para = (text) => ({ type: "paragraph", content: [{ type: "text", text }] });

async function open(content_json) {
  backend.page = { id: "today-row", date: today(), page_number: 1, lineage_id: null, lineage_mode: null,
    is_open: true, what_matters_now: "the move", content_json };
  const r = render(Page);
  await until(() => r.target.querySelector(".ProseMirror"), "the editor to mount");
  await new Promise((res) => setTimeout(res, 150));
  await tick();
  return r;
}

describe("Page — a page made by a newer version", () => {
  it("says so where the earlier-day line goes, and takes no writing", async () => {
    const { target } = await open(content(para("the plan stays"), { type: "sketch", content: [para("an arrow")] }));
    const mark = target.querySelector(".earlier-mark");
    expect(mark?.textContent.trim()).toBe("made in a newer version — update to edit this page. nothing here is lost.");
    expect(mark.dataset.mark).toBe("newer-version");
    const pm = target.querySelector(".ProseMirror");
    expect(pm.getAttribute("contenteditable")).toBe("false");
    expect(pm.textContent).toContain("the plan stays");
    await new Promise((res) => setTimeout(res, 1300));
    expect(savePageContent).not.toHaveBeenCalled();
  });

  it("the control: today's page this build can hold has no line and takes writing", async () => {
    const { target } = await open(content(para("an ordinary page")));
    expect(target.querySelector(".earlier-mark")).toBe(null);
    expect(target.querySelector(".ProseMirror").getAttribute("contenteditable")).toBe("true");
  });
});
