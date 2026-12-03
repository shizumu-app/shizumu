import { test, expect } from "@playwright/test";

// A page made by a newer version, opened in the built demo: the desktop tree
// with the real editor, extensions and save loop, over the demo's stored
// workspace. The page says why it is read-only, typing changes nothing, and
// the stored copy keeps the node this build cannot name.
const LINE = "made in a newer version — update to edit this page. nothing here is lost.";
const KEY = "shizumu.demo.v1";

test("a page made by a newer version says so, takes no typing and keeps its content", async ({ page }) => {
  await page.goto("./");
  await page.getByRole("button", { name: "ok" }).click();
  await page.locator(".ProseMirror").click();
  await page.keyboard.type("the plan stays");
  // Past both debounces (the editor's 1000ms and the demo's 500ms).
  await page.waitForTimeout(1800);

  // Rewrite today's stored page as a newer build would have written it. In
  // an init script, at the start of the next document: the demo writes its
  // own snapshot on pagehide, which would replace an edit made from here
  // before the reload.
  const stored = JSON.parse(await page.evaluate((key) => localStorage.getItem(key), KEY));
  const entry = stored.data.pages.find(([, p]) => (p.content_json || "").includes("the plan stays"));
  expect(entry).toBeTruthy();
  entry[1].content_json = JSON.stringify({ type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "the plan stays" }] },
    { type: "sketch", attrs: { strokes: 3 }, content: [{ type: "paragraph", content: [{ type: "text", text: "a drawn arrow" }] }] },
  ] });
  await page.addInitScript(([key, value]) => {
    if (sessionStorage.getItem("format-guard-seeded")) return;
    sessionStorage.setItem("format-guard-seeded", "1");
    localStorage.setItem(key, value);
  }, [KEY, JSON.stringify(stored)]);
  await page.reload();

  const editor = page.locator(".ProseMirror");
  await expect(page.locator(".earlier-mark")).toHaveText(LINE);
  await expect(editor).toHaveAttribute("contenteditable", "false");
  await expect(editor).toContainText("a drawn arrow");

  await editor.click();
  await page.keyboard.type("typed anyway");
  await page.waitForTimeout(1800);
  await expect(editor).not.toContainText("typed anyway");

  const kept = await page.evaluate((key) => {
    const stored = JSON.parse(localStorage.getItem(key));
    const entry = stored.data.pages.find(([, p]) => (p.content_json || "").includes("the plan stays"));
    return entry?.[1].content_json ?? null;
  }, KEY);
  expect(kept).toContain('"type":"sketch"');
});
