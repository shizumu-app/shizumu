// tests/loom-ui.spec.mjs
// THE BROWSER PASS OVER LOOM'S PAGE: every route, in a real browser.
//
//   npm run test:loom:ui                         every route, light and dark, 1440, 900 and 390 wide
//   npm run test:loom:ui -- --project=dark-390   one theme at one width
//   npm run test:loom:ui -- --list               what it would open
//
// loom's own tests draw its screens in a fake DOM, which can read structure
// and press a button, and cannot lay a page out. What only a browser shows
// is what this file fails on, on every route:
//
//   - a console error, or an error the page threw
//   - a request that failed, was answered 400 or worse, or went to another host
//   - the page scrolling sideways
//   - more than one primary action in main (a screen has one, or none when nothing waits on the owner)
//   - a disabled control with no visible text beside it saying why
//   - a scene id as the text of a link or a button (ids go in tooltips)
//   - a link with no address, something that acts as a button and takes no
//     focus, or a primary action the Tab key never lands on, or lands on
//     with nothing drawn to show it
//   - a screen that is not built, drew for the wrong address, could not read
//     its rows, or still says it is reading when nothing is left to wait for
//   - a blank page while a screen's rows are still coming: every route is
//     opened with its rows held back, and must show its heading and a word
//     under it before they arrive
//
// And three states a person has to cause to see, caused here by real input:
// an old link (the screen keeps its heading and says the thing is not
// found), the server not answering (one bar says so, the screen's controls
// are off with that as their reason, and it comes back by itself), and an
// address loom does not have.
//
// WHAT IT OPENS. It starts loom's UI itself, on a free port, over the
// factory's fixture instance (a made-up product in a temp git repo, reached
// through the notebook's one door, scripts/sync/loom.mjs), and closes both
// when the worker ends. The ids a route needs (the open release, a promise,
// a story, a run) are asked of that UI's own API, so nothing here knows the
// fixture's contents.
//
// To walk a UI that already runs, give its address and nothing is started:
//   LOOM_UI_URL=http://127.0.0.1:4399 npm run test:loom:ui
// Start that one read-only (node scripts/sync/loom-ui.mjs --port 4399
// --read-only): the pass only reads. It refuses port 4317, the owner's own.
//
// LOOM_UI_SHOTS=<folder> keeps a full-page picture of every route, named by
// theme, width and screen. LOOM_UI_TMP=<folder> is where the fixture's temp
// repo goes (the system temp folder when not given).
//
// THE CHECKS ARE CHECKED. The last group, "the pass catches", hands each
// check a small page that breaks its one rule and one that does not. A check
// that stopped firing would otherwise read as a clean UI.
import { test as base, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ── what the pass opens ────────────────────────────────────────────────────

/** Every route of the shell's table (loom's ui/app/shell/router.js), with
 *  the screen that must draw it. `address` is what the list prints; `hash`
 *  fills it from the ids the UI's API gave, or answers null when the
 *  instance has nothing of that kind (said as a skip, and a failure on the
 *  fixture, which holds one of everything). */
const ROUTES = [
  // The five jobs (loom T7: the console holds only the owner's decisions and the evidence for them).
  { name: "Next: what waits on you", address: "#next", screen: "next", hash: () => "#next" },
  { name: "Approve: what waits", address: "#approve", screen: "approve", hash: () => "#approve" },
  { name: "Approve: one story, only what changed", address: "#approve?story=<file>", screen: "approve", hash: (i) => (i.file ? `#approve?story=${encodeURIComponent(i.file)}` : null), lacks: "there is no written story" },
  { name: "Judge: the reds that wait", address: "#judge", screen: "judge", hash: () => "#judge" },
  { name: "Judge: one run's reds", address: "#judge?run=<id>", screen: "judge", hash: (i) => (i.run ? `#judge?run=${i.run}` : null), lacks: "nothing has run" },
  { name: "Excuse: every excuse on the open release", address: "#excuse", screen: "excuse", hash: (i) => (i.open ? "#excuse" : null), lacks: "no release is open" },
  { name: "Release: the go or no-go", address: "#release", screen: "ship", hash: (i) => (i.open ? "#release" : null), lacks: "no release is open" },
  { name: "Release: every release", address: "#release?all", screen: "releases", hash: () => "#release?all" },
  { name: "Release: one that shipped", address: "#release?v=<shipped>", screen: "releases", hash: (i) => (i.shipped ? `#release?v=${i.shipped}` : null), lacks: "no release has shipped" },
  // The evidence pages, reached from the jobs.
  { name: "Evidence: one promise", address: "#promises?promise=<id>", screen: "promise", hash: (i) => (i.promise ? `#promises?promise=${i.promise}` : null), lacks: "there is no promise" },
  { name: "Evidence: one written story", address: "#stories?story=<id>", screen: "story", hash: (i) => (i.story ? `#stories?story=${i.story}` : null), lacks: "there is no written story" },
  { name: "Evidence: a scripted journey, read only", address: "#stories?journey=<id>", screen: "story", hash: (i) => (i.journey ? `#stories?journey=${i.journey}` : null), lacks: "there is no scripted journey" },
  { name: "Evidence: one run", address: "#runs?run=<id>", screen: "run", hash: (i) => (i.run ? `#runs?run=${i.run}` : null), lacks: "nothing has run" },
  { name: "Evidence: a file link", address: "#stories?story=<id>&file=<a story's file>", screen: "viewer", hash: (i) => (i.file ? `#stories?story=${i.story}&file=${encodeURIComponent(i.file)}` : null), lacks: "there is no story file to open" },
  // Old addresses open the job nearest to them.
  { name: "An old address: the release checklist opens Next", address: "#release?v=<open>&plan", screen: "next", hash: (i) => (i.open ? `#release?v=${i.open}&plan` : "#desk"), lacks: "no release is open" },
  { name: "An old address: the hand checks open Excuse", address: "#release?v=<open>&hand", screen: "excuse", hash: (i) => (i.open ? `#release?v=${i.open}&hand` : null), lacks: "no release is open" },
  { name: "An old address: the list of stories opens Next", address: "#stories", screen: "next", hash: () => "#stories" },
  { name: "An old address: a draft opens Approve", address: "#stories?story=<id>&draft", screen: "approve", hash: (i) => (i.story ? `#stories?story=${i.story}&draft` : null), lacks: "there is no written story" },
  { name: "An old address: the reds open Judge", address: "#runs?judge", screen: "judge", hash: () => "#runs?judge" },
];

/** The ids the routes need, asked of the UI's own API. */
async function discover(url) {
  const get = async (path) => {
    const res = await fetch(url + path);
    if (!res.ok) throw new Error(`${path} answered ${res.status}: the pass reads the ids its routes need from it`);
    return res.json();
  };
  const [rail, releases, promises, stories, journeys, runs] = await Promise.all(
    ["/api/rail", "/api/releases", "/api/promises", "/api/stories?list=1", "/api/journeys", "/api/runs"].map(get));
  const written = (stories.stories ?? []).find((s) => s.kind === "written") ?? (stories.stories ?? [])[0] ?? null;
  const red = (runs.runs ?? []).find((r) => r.red) ?? (runs.runs ?? [])[0] ?? null;
  return {
    open: rail.release?.v ?? null,
    shipped: (releases.releases ?? []).find((r) => r.state === "shipped")?.v ?? null,
    promise: (promises.promises ?? [])[0]?.id ?? null,
    story: written?.id ?? null,
    file: written?.file ?? null,
    journey: (journeys.journeys ?? [])[0]?.id ?? null,
    run: red?.run ?? null,
  };
}

const OWNERS_PORT = "4317";
const test = base.extend({
  /** One UI per worker: { url, ids, fixture }. */
  ui: [async ({}, use) => {
    const given = process.env.LOOM_UI_URL;
    if (given) {
      const at = new URL(given);
      if (at.port === OWNERS_PORT) throw new Error(`${given} is the owner's own loom: the pass never opens port ${OWNERS_PORT}. Start a second one read-only on another port.`);
      const url = at.origin;
      await use({ url, ids: await discover(url), fixture: false });
      return;
    }
    // Imported here, not at the top: listing the routes needs none of loom.
    const { startUi, fixtureInstance } = await import("../scripts/sync/loom.mjs");
    const parent = process.env.LOOM_UI_TMP || tmpdir();
    mkdirSync(parent, { recursive: true });
    const instance = fixtureInstance({ parent });
    let ui = null;
    try {
      // Its own config dir: the pass never reads or makes the owner's console key.
      ui = await startUi({ instance, port: 0, configDir: join(parent, `loom-config-${process.pid}`) });
      await use({ url: ui.url, ids: await discover(ui.url), fixture: true });
    } finally {
      await ui?.close();
      instance.close();
    }
  }, { scope: "worker" }],
});

// ── what the pass watches ──────────────────────────────────────────────────

// The one face loom does not serve itself yet: DM Mono 400, through one
// stylesheet link (loom's ui/app/index.html says when it goes). The pass
// answers that host with an empty stylesheet, so no run of it needs the
// network, and any OTHER outside host is a failure.
const FONT_HOST = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//;
const EVENTS = /\/api\/events(\?|$)/;

/** Listens to a page from before it loads: the console, thrown errors, and
 *  every request. `problems()` is what went wrong so far; `quietFor()` is
 *  how long no request has been in flight (the event stream never ends, so
 *  it is left out). */
async function watch(page, origin) {
  const found = [];
  const flying = new Set();
  let moved = Date.now();
  const move = () => { moved = Date.now(); };
  const short = (url) => (url.startsWith(origin) ? url.slice(origin.length) : url);
  await page.route(FONT_HOST, (route) => route.fulfill({ status: 200, contentType: "text/css", body: "" }));
  page.on("console", (m) => { if (m.type() === "error") found.push(`the console says: ${m.text().slice(0, 300)}`); });
  page.on("pageerror", (err) => found.push(`the page threw: ${String(err?.message ?? err).slice(0, 300)}`));
  page.on("request", (r) => {
    const url = r.url();
    if (/^(data|blob|about):/.test(url) || FONT_HOST.test(url)) return;
    if (!url.startsWith(`${origin}/`) && url !== origin) found.push(`the page asked another host: ${url.slice(0, 200)}`);
    if (EVENTS.test(url)) return;
    flying.add(r); move();
  });
  page.on("requestfinished", (r) => { if (flying.delete(r)) move(); });
  page.on("requestfailed", (r) => {
    if (flying.delete(r)) move();
    if (FONT_HOST.test(r.url()) || EVENTS.test(r.url())) return;
    found.push(`a request failed: ${short(r.url())} (${r.failure()?.errorText ?? "no reason given"})`);
  });
  page.on("response", (r) => { if (r.status() >= 400 && !FONT_HOST.test(r.url())) found.push(`answered ${r.status()}: ${short(r.url())}`); });
  return {
    problems: () => [...new Set(found)],
    quietFor: () => (flying.size ? 0 : Date.now() - moved),
  };
}

/** The route is drawn: the shell named a screen (or said there is no such
 *  place), and no request has been in flight for a quarter of a second. */
async function settled(page, seen) {
  await page.waitForFunction(() => {
    const main = document.querySelector("main");
    return !!main && (main.hasAttribute("data-screen") || main.querySelector("h1")?.textContent === "No such place");
  }, null, { timeout: 15_000 });
  await expect.poll(() => seen.quietFor(), { timeout: 15_000, intervals: [50, 100, 100, 250] }).toBeGreaterThanOrEqual(250);
}

/** What is wrong with the page as it is drawn. Runs in the browser, so it
 *  uses nothing from this file. `screen` is the screen this address must
 *  draw, or null to leave that unchecked. */
function pageProblems({ screen }) {
  const out = [];
  const text = (el) => (el?.innerText ?? el?.textContent ?? "").replace(/\s+/g, " ").trim();
  const shown = (el) => {
    if (!el || !el.isConnected) return false;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const name = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/).join(".")}` : ""}`;
  const main = document.querySelector("main");
  if (!main) return ["the page has no main"];

  // The screen itself.
  // Not built: the router's word for a screen whose file is missing or
  // broken (data-missing), or a screen that only says so itself.
  if (main.hasAttribute("data-missing") || /This screen is not built yet/.test(text(main))) out.push(`the ${main.getAttribute("data-missing") ?? main.getAttribute("data-screen") ?? "drawn"} screen is not built: the page says "${text(main).slice(0, 80)}"`);
  // Still reading, once the page has gone quiet: a placeholder that ends in
  // an ellipsis ("Reading the runs…") is a load that never drew its rows.
  // An empty state is a sentence, and ends in a full stop.
  for (const el of main.querySelectorAll(".placeholder")) if (shown(el) && /(…|\.\.\.)$/.test(text(el))) out.push(`the screen still says it is reading, with nothing left to wait for: "${text(el).slice(0, 80)}"`);
  if (screen && main.getAttribute("data-screen") !== screen) out.push(`this address should draw the ${screen} screen, and drew ${main.getAttribute("data-screen") ?? "none"}`);
  for (const el of main.querySelectorAll("[data-load-error]")) out.push(`the screen could not read its rows: ${text(el).slice(0, 200)}`);
  if (![...main.querySelectorAll("h1")].some(shown)) out.push("main has no heading: a screen says where the owner is");

  // Sideways scroll, with what sticks out.
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth + 1) {
    const wide = [...document.body.querySelectorAll("*")].filter((el) => shown(el) && el.getBoundingClientRect().right > root.clientWidth + 1);
    const deepest = wide.filter((el) => !wide.some((other) => other !== el && el.contains(other))).slice(0, 3).map(name);
    out.push(`the page scrolls sideways: ${root.scrollWidth} px of page in a ${root.clientWidth} px window${deepest.length ? ` (${deepest.join(", ")})` : ""}`);
  }

  // One primary action.
  const primaries = [...main.querySelectorAll(".primary")].filter(shown);
  if (primaries.length > 1) out.push(`${primaries.length} primary actions in main, and a screen has one: ${primaries.map((el) => `"${text(el)}"`).join(", ")}`);
  for (const el of primaries) {
    const reachable = (el.matches("a[href], button, input, select, textarea") || el.hasAttribute("tabindex")) && el.tabIndex >= 0;
    if (!reachable && !el.disabled) out.push(`the primary action "${text(el)}" cannot be reached by keyboard (${name(el)})`);
  }

  // A disabled control says why, in text a person can see.
  for (const el of document.querySelectorAll("button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled='true']")) {
    if (!shown(el) || el.getAttribute("aria-busy") === "true") continue;
    // The reason is the control's own, or its region's (the whole of main, when the server is gone).
    const ids = (el.getAttribute("aria-describedby") ?? el.closest("[aria-describedby]")?.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
    if (!ids.map((id) => document.getElementById(id)).some((why) => shown(why) && text(why))) out.push(`"${text(el) || el.getAttribute("aria-label") || name(el)}" is disabled, and no visible text says why`);
  }

  // A scene's id is never what a link or a button reads: S3.104-phone, J1.2.
  // A story's own id (S3, J7) beside its title is how a story is named.
  for (const el of document.querySelectorAll("a, button")) {
    if (!shown(el)) continue;
    const id = text(el).match(/(?:^|[^\w.])([SJ]\d+\.\d[\w.-]*)/);
    if (id) out.push(`a scene id is the text of a ${el.tagName === "A" ? "link" : "button"}: "${text(el).slice(0, 80)}" (${id[1]} goes in the tooltip)`);
  }

  // A link with no address is not a link to the keyboard.
  for (const el of document.querySelectorAll("a:not([href])")) if (shown(el) && text(el)) out.push(`a link has no address, so the keyboard cannot reach it: "${text(el).slice(0, 80)}"`);
  // Nor is something that only says it is a control (role, or a click
  // written on it) and takes no focus.
  for (const el of document.querySelectorAll("[role='button'], [role='link'], [role='tab'], [role='checkbox'], [role='switch'], [role='menuitem'], [onclick]")) {
    if (!shown(el) || el.matches("a[href], button, input, select, textarea, summary") || el.classList.contains("primary")) continue;
    if (!(el.hasAttribute("tabindex") && el.tabIndex >= 0)) out.push(`"${text(el).slice(0, 80) || name(el)}" acts as a control and takes no focus, so the keyboard cannot reach it (${name(el)})`);
  }
  return out;
}

/** The keyboard, for real: Tab from the top of main until the screen's
 *  primary action has the focus. What the page's own markup cannot show is
 *  what this finds: a primary inside a region turned off, a key handler that
 *  eats Tab, a focus that lands and draws nothing.
 *  A screen with no primary action (a list), or one whose primary is off
 *  with its reason said, has nothing to reach: no key is pressed. */
const TAB_LIMIT = 150;
async function keyboardProblems(page) {
  const look = () => page.evaluate(() => {
    const main = document.querySelector("main");
    const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (typeof el.checkVisibility !== "function" || el.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true })); };
    const words = (el) => (el?.innerText ?? el?.textContent ?? "").replace(/\s+/g, " ").trim();
    const primary = main ? [...main.querySelectorAll(".primary")].find((el) => shown(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true") : null;
    if (!primary) return { want: false };
    const at = document.activeElement, css = getComputedStyle(primary);
    // Where the focus is, as a place in the page: the same text for the same element.
    const place = (el) => { const path = []; for (let e = el; e && e.parentElement; e = e.parentElement) path.unshift([...e.parentElement.children].indexOf(e)); return path.join("."); };
    const nowhere = !at || at === document.body || at === document.documentElement;
    return {
      want: true, label: words(primary), on: at === primary,
      at: nowhere ? null : place(at), atWords: nowhere ? "" : words(at).slice(0, 60) || at.tagName.toLowerCase(),
      ring: (css.outlineStyle !== "none" && parseFloat(css.outlineWidth) > 0) || css.boxShadow !== "none",
    };
  });
  if (!(await look()).want) return [];
  // From the top of main: the shell puts the focus on the heading of a new
  // page and the skip link puts it on main, so the next Tab is main's first control.
  await page.evaluate(() => { document.activeElement?.blur?.(); document.querySelector("main")?.focus?.(); });
  const been = new Set();
  let last;
  for (let n = 1; n <= TAB_LIMIT; n++) {
    await page.keyboard.press("Tab");
    const s = await look();
    if (!s.want) return [];      // the screen redrew without one while the keys were pressed
    if (s.on) return s.ring ? [] : [`the primary action "${s.label}" takes the focus and draws nothing to show it`];
    // The same control twice running: a key handler kept the focus there.
    if (s.at !== null && s.at === last) return [`Tab does not move the focus off "${s.atWords}", so the keyboard cannot reach the primary action "${s.label}"`];
    // A place seen before (or the page's edge twice): Tab has been all the way round.
    if (been.has(s.at)) return [`Tab went round the whole page and never landed on the primary action "${s.label}"`];
    been.add(s.at); last = s.at;
  }
  // Not reported, and that is a limit of this walk, not a pass: with more
  // than TAB_LIMIT stops in the page (a long list on a real instance) the
  // walk cannot say the button is unreachable, only that it is far.
  return [];
}

// What the shell itself reads before it draws any screen (the rail's numbers
// and the plain titles), and the stream it listens on: never held back.
const SHELLS_OWN = /\/api\/(rail|plain|events)(\?|$)/;
/** Holds back every request for rows until `release()`: the page as it is
 *  while a slow server has not answered yet. */
async function hold(page) {
  let release;
  const open = new Promise((done) => { release = done; });
  await page.route((url) => url.pathname.startsWith("/api/") && !SHELLS_OWN.test(url.pathname + url.search), async (route) => { await open; await route.fallback(); });
  return { release };
}
/** What is wrong with a screen while its rows are still coming (design: the
 *  heading at once, the rows as a quiet placeholder, never a blank page). */
async function loadingProblems(page) {
  const named = await page.waitForFunction(() => {
    const main = document.querySelector("main");
    return !!main && (main.hasAttribute("data-screen") || main.querySelector("h1")?.textContent === "No such place");
  }, null, { timeout: 15_000 }).then(() => true, () => false);
  if (!named) return ["with its rows held back, the shell never named a screen: the whole page waits on its rows"];
  const drew = () => page.evaluate(() => {
    const main = document.querySelector("main");
    const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const words = (el) => (el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
    const h1 = [...main.querySelectorAll("h1")].find((el) => seen(el) && words(el));
    return { heading: h1 ? words(h1) : "", under: h1 ? words(main).replace(words(h1), "").trim() : words(main) };
  });
  // The screen's own file is fetched before it can draw: a moment for that.
  await expect.poll(async () => { const d = await drew(); return !!(d.heading && d.under); }, { timeout: 3_000, intervals: [50, 100, 200] }).toBe(true).catch(() => {});
  const d = await drew();
  if (!d.heading) return ["while its rows are still coming the screen shows no heading: a blank page"];
  if (!d.under) return [`while its rows are still coming the screen shows "${d.heading}" and nothing under it: say what is being read`];
  return [];
}

const SHOTS = process.env.LOOM_UI_SHOTS || null;
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ── every route ────────────────────────────────────────────────────────────

test.describe("every route", () => {
  for (const route of ROUTES) {
    test(`${route.name} · ${route.address}`, async ({ page, ui }, info) => {
      const hash = route.hash(ui.ids);
      // The fixture holds one of everything: a route it cannot fill is a
      // broken fixture, never a skip. Another instance may truly have none.
      if (hash === null && ui.fixture) throw new Error(`the fixture instance should let this route open, and ${route.lacks}`);
      test.skip(hash === null, `${route.lacks} on this instance`);
      // With no release open, #release is the list of releases (and Start).
      const screen = route.screen === "ship" && !ui.ids.open ? "releases" : route.screen;

      const seen = await watch(page, ui.url);
      // First with its rows held back, as on a slow server; then let them come.
      const held = await hold(page);
      await page.goto(`${ui.url}/${hash}`);
      const early = await loadingProblems(page);
      held.release();
      await settled(page, seen);
      const problems = [...early, ...seen.problems(), ...(await page.evaluate(pageProblems, { screen }))];
      // The picture first: the keyboard walk leaves a focus ring on the page.
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: join(SHOTS, `${info.project.name}-${slug(route.name)}.png`), fullPage: true });
      }
      problems.push(...(await keyboardProblems(page)), ...seen.problems().filter((p) => !problems.includes(p)));
      expect(problems, `${hash} in ${info.project.name}`).toEqual([]);
    });
  }

  test("an address loom does not have says so · #nowhere", async ({ page, ui }, info) => {
    const seen = await watch(page, ui.url);
    await page.goto(`${ui.url}/#nowhere`);
    await settled(page, seen);
    await expect(page.locator("main h1")).toHaveText("No such place");
    // The five jobs are offered, each a link the keyboard reaches.
    await expect(page.locator("main a[href]")).toHaveCount(5);
    expect([...seen.problems(), ...(await page.evaluate(pageProblems, { screen: null }))], `#nowhere in ${info.project.name}`).toEqual([]);
  });

  // An old link: the thing it names is gone (a promise retired, a run no
  // longer kept). The screen keeps its heading, says so under it and offers
  // a way on; the page does not go blank, stay reading, throw, or scroll
  // sideways.
  for (const old of [
    { name: "a promise", hash: "#promises?promise=999999", screen: "promise" },
    { name: "a story", hash: "#stories?story=S999999", screen: "story" },
    { name: "a run", hash: "#runs?run=1999-01-01T00-00-00-000Z-nosuch", screen: "run" },
  ]) {
    test(`an old link to ${old.name} says so and offers a way on · ${old.hash}`, async ({ page, ui }, info) => {
      const seen = await watch(page, ui.url);
      await page.goto(`${ui.url}/${old.hash}`);
      await settled(page, seen);
      const problems = [...seen.problems(), ...(await page.evaluate(pageProblems, { screen: old.screen })), ...(await keyboardProblems(page))];
      // The refusal itself is expected: the server's 404, the browser's own
      // console line for it, and the shell saying so when the screen left
      // that to it. Anything else is a problem as on any route.
      const refusal = (p) => /^answered 404: \/api\//.test(p) || /^the console says: Failed to load resource: .*404/.test(p) || /^the screen could not read its rows: /.test(p);
      expect(problems.filter((p) => !refusal(p)), `${old.hash} in ${info.project.name}`).toEqual([]);
      const drawn = await page.evaluate(() => {
        const main = document.querySelector("main"), words = (el) => (el?.innerText ?? "").replace(/\s+/g, " ").trim();
        const h1 = words(main.querySelector("h1"));
        return { under: words(main).replace(h1, "").trim(), links: [...main.querySelectorAll("a[href]")].filter((a) => a.getBoundingClientRect().width > 0).length };
      });
      expect(drawn.under, `${old.hash} says, under its heading, that the thing is not there`).not.toBe("");
      expect(drawn.links, `${old.hash} offers a link to go on by`).toBeGreaterThan(0);
    });
  }

  test("the server not answering is said once, turns the screen's controls off, and passes by itself", async ({ page, ui }, info) => {
    const seen = await watch(page, ui.url);
    await page.goto(`${ui.url}/#next`);
    await settled(page, seen);
    await expect(page.locator("#gone")).toBeHidden();
    // The server stops answering, and the owner goes to another place.
    const dead = (route) => route.abort("connectionrefused");
    const rows = (url) => url.pathname.startsWith("/api/") && !/\/api\/events/.test(url.pathname);
    await page.route(rows, dead);
    await page.locator('#rail a[data-screen="judge"]').click();
    await expect(page.locator("#gone")).toBeVisible();
    await expect(page.locator("#gone")).toHaveText(/not answering/);
    await expect(page.locator("main")).toHaveAttribute("aria-describedby", "gone");
    expect(await page.evaluate(() => document.querySelector("main").inert), "the screen's controls are off while the server is gone").toBe(true);
    // What the layout must still hold with the bar in: no sideways scroll, and
    // nothing disabled without a reason (the bar is the reason).
    const while_ = (await page.evaluate(pageProblems, { screen: null })).filter((p) => /scrolls sideways|is disabled, and no visible text/.test(p));
    expect(while_, `with the server gone, in ${info.project.name}`).toEqual([]);
    // It answers again, and the next thing the owner does clears the bar.
    await page.unroute(rows, dead);
    await page.locator('#rail a[data-screen="approve"]').click();
    await expect(page.locator("#gone")).toBeHidden();
    await expect(page.locator("main")).not.toHaveAttribute("aria-describedby", "gone");
    await expect(page.locator("main")).toHaveAttribute("data-screen", "approve");
  });
});

// ── the pass catches what it says it catches ───────────────────────────────

test.describe("the pass catches", () => {
  const HOST = "http://loom.test";
  /** A page of the shell's shape, served from a made-up host with no server:
   *  `main` is what a screen would draw, `rail` what sits beside it. */
  const shell = ({ main = "<h1>Release</h1><p>Nothing to do.</p>", rail = "", attrs = 'data-screen="desk"', head = "" } = {}) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>loom</title>
    <style>body { margin: 0; font: 15px sans-serif; } .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }</style>${head}</head>
    <body><nav id="rail">${rail}</nav><main id="main" tabindex="-1" ${attrs}>${main}</main></body></html>`;
  /** The problems the pass reports for that page. `also` answers other paths of the made-up host. */
  async function problemsOf(page, html, { screen = "desk", also = {} } = {}) {
    await page.route(`${HOST}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
      if (path in also) return also[path] === "abort" ? route.abort("connectionrefused") : route.fulfill(also[path]);
      return route.fulfill({ status: 404, contentType: "text/plain", body: "not found" });
    });
    const seen = await watch(page, HOST);
    await page.goto(`${HOST}/`);
    await page.waitForLoadState("load");
    await expect.poll(() => seen.quietFor(), { timeout: 5_000 }).toBeGreaterThanOrEqual(100);
    return [...seen.problems(), ...(await page.evaluate(pageProblems, { screen })), ...(await keyboardProblems(page))];
  }
  const one = (problems, like) => { expect(problems).toHaveLength(1); expect(problems[0]).toMatch(like); };

  test("nothing, on a page that keeps every rule", async ({ page }) => {
    expect(await problemsOf(page, shell({
      main: `<h1>Release</h1><a class="button primary" href="#release?v=1&plan">Review the Plan</a> <button type="button">Add a Fix</button>
        <a href="#stories?story=S3" title="S3.104-phone">S3 editing an earlier day's page</a>
        <button type="button" disabled aria-describedby="why">Build the App</button> <span id="why">the phone is busy: a run started 3 min ago</span>`,
    }))).toEqual([]);
  });

  test("two primary actions in main", async ({ page }) => {
    one(await problemsOf(page, shell({ main: '<h1>Release</h1><button type="button" class="button primary">Prove What Is Left</button> <a class="button primary" href="#judge">Judge 3 Reds</a>' })),
      /^2 primary actions in main, and a screen has one: "Prove What Is Left", "Judge 3 Reds"$/);
  });

  test("one primary in main, whatever the rail holds", async ({ page }) => {
    // Nothing is reported, and that is the rule: a screen has one primary
    // action, and the shell's own controls beside it are not the screen's.
    // A primary that is not drawn (a closed fold) is not on the screen either.
    expect(await problemsOf(page, shell({
      rail: '<button type="button" class="primary">Stop</button>',
      main: '<h1>Release</h1><button type="button" class="button primary">Ship</button><div hidden><button type="button" class="button primary">Start</button></div>',
    }))).toEqual([]);
  });

  test("a disabled control with no reason beside it", async ({ page }) => {
    one(await problemsOf(page, shell({ main: '<h1>Release</h1><button type="button" disabled>Build the App</button>' })), /^"Build the App" is disabled, and no visible text says why$/);
  });

  test("a disabled control whose reason is not drawn, or is only a tooltip", async ({ page }) => {
    const problems = await problemsOf(page, shell({
      main: `<h1>Release</h1><button type="button" disabled aria-describedby="a">Prove</button><span id="a" hidden>the phone is offline</span>
        <button type="button" disabled title="no build yet">Ship</button>
        <button type="button" disabled aria-describedby="b">Mark Built</button><span id="b" class="visually-hidden"></span>`,
    }));
    expect(problems).toEqual(['"Prove" is disabled, and no visible text says why', '"Ship" is disabled, and no visible text says why', '"Mark Built" is disabled, and no visible text says why']);
  });

  test("nothing, for a control that is busy, or off with its whole region for one said reason", async ({ page }) => {
    // Not reported, on purpose, twice over. A pressed button is disabled
    // until its answer comes (aria-busy): that is not a refusal, and it has
    // no reason to give.
    expect(await problemsOf(page, shell({ main: '<h1>Release</h1><button type="button" disabled aria-busy="true">Queueing</button>' }))).toEqual([]);
    // And when the server is gone the shell turns main off as a whole and
    // says why once, in its bar: every control in it has that reason.
    expect(await problemsOf(page, shell({
      rail: '<p id="gone" role="alert">The server is not answering.</p>',
      attrs: 'data-screen="desk" inert aria-describedby="gone"',
      main: '<h1>Release</h1><button type="button" disabled>Add a Fix</button>',
    }))).toEqual([]);
  });

  test("a scene id as the text of a link or a button", async ({ page }) => {
    const problems = await problemsOf(page, shell({ main: '<h1>Run</h1><a href="#runs?run=r&check=S3.104-phone">S3.104-phone</a> <button type="button">Judge J1.2</button> <a href="#stories?story=S106">S106 tidying up</a>' }));
    expect(problems).toEqual([
      'a scene id is the text of a link: "S3.104-phone" (S3.104-phone goes in the tooltip)',
      'a scene id is the text of a button: "Judge J1.2" (J1.2 goes in the tooltip)',
    ]);
  });

  test("a page that scrolls sideways, naming what sticks out", async ({ page }) => {
    one(await problemsOf(page, shell({ main: '<h1>Runs</h1><table class="wide" style="width: 2400px"><tr><td>a row</td></tr></table>' })), /^the page scrolls sideways: \d+ px of page in a \d+ px window \(.*td/);
  });

  test("a console error, and an error the page threw", async ({ page }) => {
    const problems = await problemsOf(page, shell({ main: '<h1>Release</h1><script>console.error("the rail could not be read"); setTimeout(() => { throw new Error("rows is not iterable"); }, 0);</script>' }));
    expect(problems).toEqual(["the console says: the rail could not be read", "the page threw: rows is not iterable"]);
  });

  test("a request that failed, and one answered with an error", async ({ page }) => {
    const problems = await problemsOf(page, shell({ main: '<h1>Release</h1><script>fetch("/api/desk").catch(() => {}); fetch("/api/rig").catch(() => {});</script>' }),
      { also: { "/api/desk": { status: 500, contentType: "application/json", body: '{"error":"no"}' }, "/api/rig": "abort" } });
    expect(problems.filter((p) => !p.startsWith("the console says"))).toEqual(expect.arrayContaining(["answered 500: /api/desk", expect.stringMatching(/^a request failed: \/api\/rig \(/)]));
    expect(problems.filter((p) => !p.startsWith("the console says"))).toHaveLength(2);
  });

  test("a request to another host, but for the one stylesheet of the mono face", async ({ page }) => {
    await page.route("https://cdn.example.test/**", (route) => route.fulfill({ status: 200, contentType: "text/css", body: "" }));
    one(await problemsOf(page, shell({ head: '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=DM+Mono:wght@400&display=swap"><link rel="stylesheet" href="https://cdn.example.test/theme.css">' })),
      /^the page asked another host: https:\/\/cdn\.example\.test\/theme\.css$/);
  });

  test("a screen that is not built, drew for another address, or could not read its rows", async ({ page }) => {
    expect(await problemsOf(page, shell({ attrs: 'data-screen="plan" data-missing="plan"', main: "<h1>Plan</h1><p>This screen is not built yet.</p>" }), { screen: "plan" }))
      .toEqual(['the plan screen is not built: the page says "Plan This screen is not built yet."']);
    expect(await problemsOf(page, shell({ attrs: 'data-screen="releases"' }), { screen: "desk" })).toEqual(["this address should draw the desk screen, and drew releases"]);
    expect(await problemsOf(page, shell({ main: '<h1>Promise</h1><p data-load-error role="alert">Not found: no promise 999. The link may be old.</p>' })))
      .toEqual(["the screen could not read its rows: Not found: no promise 999. The link may be old."]);
    expect(await problemsOf(page, shell({ main: "<p>Nothing here.</p>" }))).toEqual(["main has no heading: a screen says where the owner is"]);
    // A screen that only says so itself, with no word from the router.
    expect(await problemsOf(page, shell({ attrs: 'data-screen="judge"', main: '<h1>Judge</h1><p class="placeholder">This screen is not built yet.</p>' }), { screen: "judge" }))
      .toEqual(['the judge screen is not built: the page says "Judge This screen is not built yet."']);
  });

  test("a screen still reading when nothing is left to wait for, and not one that says it is empty", async ({ page }) => {
    const problems = await problemsOf(page, shell({
      main: `<h1>Runs</h1><p class="placeholder">Reading the runs…</p><p class="placeholder">No run before today is kept on this machine.</p>
        <details><summary>History</summary><p class="placeholder">Reading the commits…</p></details>
        <div hidden><p class="placeholder">Reading the plan…</p></div>`,
    }));
    // The second placeholder is an empty state. The third is inside a fold
    // nobody opened (it reads when opened) and the fourth is not drawn at
    // all: none of the three is a stuck load.
    expect(problems).toEqual(['the screen still says it is reading, with nothing left to wait for: "Reading the runs…"']);
  });

  test("a blank page while a screen's rows are still coming", async ({ page }) => {
    /** A page that asks for its rows and draws `first` at once, `then` when they come. */
    const slow = (first) => shell({ main: first, head: `<script>addEventListener("DOMContentLoaded", () => fetch("/api/runs").then(() => { document.querySelector("main").innerHTML = "<h1>Runs</h1><p>Yesterday, 14 passed.</p>"; }));</script>` });
    const whileHeld = async (first) => {
      await page.route(`${HOST}/**`, (route) => (new URL(route.request().url()).pathname === "/" ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: slow(first) }) : route.fulfill({ status: 200, contentType: "application/json", body: "{}" })));
      const held = await hold(page);
      await page.goto(`${HOST}/`);
      const early = await loadingProblems(page);
      held.release();
      // Once they come the page is whole, whatever it showed before.
      await expect(page.locator("main p")).toHaveText("Yesterday, 14 passed.");
      await page.unrouteAll({ behavior: "wait" });
      return early;
    };
    expect(await whileHeld("")).toEqual(["while its rows are still coming the screen shows no heading: a blank page"]);
    expect(await whileHeld("<h1>Runs</h1>")).toEqual(['while its rows are still coming the screen shows "Runs" and nothing under it: say what is being read']);
    // Nothing is reported for a heading with a word under it: that is the rule kept.
    expect(await whileHeld('<h1>Runs</h1><p class="placeholder">Reading the runs…</p>')).toEqual([]);
  });

  test("a link with no address, and a primary action the keyboard cannot reach", async ({ page }) => {
    const problems = await problemsOf(page, shell({ main: '<h1>Stories</h1><a>Open the story</a> <span class="button primary" onclick="void 0">Prove All 4</span>' }));
    expect(problems).toEqual([
      'the primary action "Prove All 4" cannot be reached by keyboard (span.button.primary)',
      'a link has no address, so the keyboard cannot reach it: "Open the story"',
      // And the walk says the same of the primary, from the keys' side.
      'Tab went round the whole page and never landed on the primary action "Prove All 4"',
    ]);
  });

  test("something that acts as a control and takes no focus", async ({ page }) => {
    const problems = await problemsOf(page, shell({
      main: `<h1>Steps</h1><div role="button" class="chip">Mark Built</div> <span onclick="void 0">more</span>
        <div role="button" tabindex="0">Show the Rest</div> <a href="#stories" role="tab">Stories</a>`,
    }));
    // The last two take the focus (a tabindex, a real link): not reported.
    expect(problems).toEqual([
      '"Mark Built" acts as a control and takes no focus, so the keyboard cannot reach it (div.chip)',
      '"more" acts as a control and takes no focus, so the keyboard cannot reach it (span)',
    ]);
  });

  test("a primary action Tab never lands on, though its own markup is right", async ({ page }) => {
    // A real button, in a part of the screen that is turned off: nothing in
    // its own attributes says so, and only pressing Tab finds it.
    one(await problemsOf(page, shell({ main: '<h1>Ship</h1><a href="#release">Back to the Release</a><div inert><button type="button" class="button primary">Ship 1.3.0</button></div><a href="#runs">Runs</a>' })),
      /^Tab went round the whole page and never landed on the primary action "Ship 1\.3\.0"$/);
    // A field that eats the Tab key holds the focus where it is.
    one(await problemsOf(page, shell({ main: '<h1>Draft</h1><textarea aria-label="The notes" onkeydown="if (event.key === \'Tab\') event.preventDefault()">a note</textarea> <button type="button" class="button primary">Approve</button>' })),
      /^Tab does not move the focus off "textarea", so the keyboard cannot reach the primary action "Approve"$/);
  });

  test("a primary action that takes the focus and draws nothing to show it", async ({ page }) => {
    one(await problemsOf(page, shell({ head: "<style>.primary:focus { outline: none; }</style>", main: '<h1>Release</h1><a href="#runs">Runs</a> <button type="button" class="button primary">Build the App</button>' })),
      /^the primary action "Build the App" takes the focus and draws nothing to show it$/);
  });

  test("nothing, when Tab lands on the primary and a ring shows, or the screen has none to reach", async ({ page }) => {
    // Nothing is reported, for two different reasons. The first page's
    // primary is two Tab presses in and the browser draws its ring.
    expect(await problemsOf(page, shell({ main: '<h1>Release</h1><a href="#runs">Runs</a> <button type="button" class="button primary">Build the App</button>' }))).toEqual([]);
    // The second is a list: no primary action, so no key is pressed at all.
    expect(await problemsOf(page, shell({ main: '<h1>Runs</h1><a href="#runs?run=r1">Yesterday, 14 passed</a>' }))).toEqual([]);
  });
});
