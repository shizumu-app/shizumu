// Layout facts asserted as numbers, not pictures. A screenshot baseline
// would catch these too, but the baselines wait on a re-record; a rect
// comparison needs none and says exactly what broke.
//
//   npx playwright test tests/vr/geometry.spec.js --project android-webview
import { test, expect } from "@playwright/test";

test.describe("phone layout geometry", () => {
  test.beforeEach(() => {
    test.skip(test.info().project.name !== "android-webview", "the phone layout's facts");
  });

  test("a chart's type chip sits under the chart, not on it", async ({ page }) => {
    // The phone's charts fill the column, and the chip (absolute,
    // bottom-right) printed "flowchart" over the chart's last node until
    // the chart block reserved a line for it (prose.css, .ps-canvas).
    await page.goto("/?vr=1&scene=mk-shell-tools&theme=cream");
    await page.waitForFunction(() => window.__VR_READY__ === true, null, { timeout: 60000 });
    await page.waitForFunction(() => document.querySelector(".chart-block .chart-render svg"), null, { timeout: 60000 });
    const { chip, svg } = await page.evaluate(() => {
      const r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
      return {
        chip: r(document.querySelector(".chart-block .block-type-chip")),
        svg: r(document.querySelector(".chart-block .chart-render svg")),
      };
    });
    const overlaps = !(chip.top >= svg.bottom || chip.bottom <= svg.top || chip.left >= svg.right || chip.right <= svg.left);
    expect(overlaps, `chip ${JSON.stringify(chip)} over chart ${JSON.stringify(svg)}`).toBe(false);
  });
});

test.describe("laptop layout geometry", () => {
  test.beforeEach(() => {
    test.skip(test.info().project.name !== "win-webview2", "the laptop layout's facts");
  });

  // On half a screen the "?" lay on the settings gear, and a click on the
  // gear opened the shortcuts: settings could not be reached with the mouse
  // (1.0.3 and before).
  test("the settings gear is clear of the ? at every window width", async ({ page }) => {
    await page.goto("/?vr=1&theme=cream");
    const gear = page.locator('.bottom-bar button[aria-label="settings"]');
    await gear.waitFor();
    const touching = [];
    for (const width of [482, 560, 640, 768, 800, 880, 920, 1024, 1280]) {
      await page.setViewportSize({ width, height: 700 });
      const g = await gear.boundingBox();
      const h = await page.locator(".help-toggle").boundingBox();
      if (g.x + g.width > h.x && g.y + g.height > h.y) touching.push(width);
    }
    expect(touching).toEqual([]);
    await page.setViewportSize({ width: 560, height: 700 });
    await gear.click({ timeout: 3000 });
    await expect(page.locator(".settings-row").first()).toBeVisible();
  });

  test("every choice in settings can be pressed in a narrow window", async ({ page }) => {
    await page.goto("/?vr=1&theme=cream");
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.locator('.bottom-bar button[aria-label="settings"]').click();
    await page.locator(".seg-btn").first().waitFor();
    const cut = [];
    for (const width of [482, 490, 520, 560, 640, 768, 1100]) {
      await page.setViewportSize({ width, height: 900 });
      cut.push(...await page.evaluate((w) => {
        const row = document.querySelector(".settings-row").getBoundingClientRect();
        return [...document.querySelectorAll(".seg-btn")]
          .filter((el) => { const r = el.getBoundingClientRect(); return r.left < row.left - 1 || r.right > row.right + 1; })
          .map((el) => `${w}: ${el.textContent.trim()}`);
      }, width));
    }
    expect(cut).toEqual([]);
  });
});
