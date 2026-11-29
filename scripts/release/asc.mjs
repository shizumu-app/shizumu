#!/usr/bin/env node
// App Store Connect from CI and from the laptop (0.8.4).
//
// Until 0.8.4 three things about Apple were hand steps after every tag:
// adding the TestFlight build to the public beta group and submitting it for
// beta review, finding out whether Apple had even taken the build, and
// noticing that an agreement had expired (which stopped 0.8.3's mac builds
// and silently emptied its TestFlight upload). This does all three with the
// App Store Connect API key ios.yml already holds.
//
//   node scripts/release/asc.mjs agreements
//       exit 1 when Apple refuses the key because an agreement is missing
//       or expired; `release cut` runs it before printing the tag command
//   node scripts/release/asc.mjs status --version 0.8.4
//       the newest build of that version: processing, beta review, groups
//   node scripts/release/asc.mjs testflight --version 0.8.4 --build 1023 \
//       [--metainfo src-tauri/resources/app.shizumu.Shizumu.metainfo.xml]
//       waits for the build to finish processing, sets "what to test" from
//       the metainfo's entry for that version, adds the build to the beta
//       group and submits it for beta review. ios.yml runs it after the
//       upload. The metainfo, not the release note: website/ never reaches
//       the public mirror where ios.yml runs, and src-tauri/ does.
//
// env: ASC_KEY_ID, ASC_ISSUER_ID, and ASC_PRIVATE_KEY (the .p8, plain or
//      base64 as ios.yml stores it) or ASC_KEY_PATH (a path to the .p8);
//      ASC_BUNDLE_ID (default app.shizumu.Shizumu);
//      ASC_BETA_GROUP (default "public beta").
//
// No dependencies: the token is an ES256 JWT signed with node's crypto.
// Nothing here prints the key or the token.

import { readFileSync } from "node:fs";
import { createSign } from "node:crypto";
import { pathToFileURL } from "node:url";

const API = "https://api.appstoreconnect.apple.com/v1";

/** The .p8 key from the environment: a path, a PEM, or the base64 of a PEM. */
export function loadAscKey(env = process.env, readFile = (p) => readFileSync(p, "utf8")) {
  const id = env.ASC_KEY_ID, issuer = env.ASC_ISSUER_ID;
  if (!id || !issuer) return null;
  let pem = env.ASC_KEY_PATH ? readFile(env.ASC_KEY_PATH) : env.ASC_PRIVATE_KEY;
  if (!pem) return null;
  if (!pem.includes("BEGIN")) pem = Buffer.from(pem, "base64").toString("utf8");
  if (!pem.includes("BEGIN PRIVATE KEY")) throw new Error("the App Store Connect key is not a .p8 private key");
  return { id, issuer, pem };
}

/** The signed JWT App Store Connect takes as a bearer token (20 minutes). */
export function ascJwt(key, now = Math.floor(Date.now() / 1000)) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "ES256", kid: key.id, typ: "JWT" });
  const claim = b64({ iss: key.issuer, iat: now, exp: now + 1200, aud: "appstoreconnect-v1" });
  const sign = createSign("SHA256");
  sign.update(`${head}.${claim}`);
  // JOSE wants the raw r||s signature, not DER.
  return `${head}.${claim}.${sign.sign({ key: key.pem, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

/** Is this refusal the expired or missing agreement? Apple answers 403 with
 *  its reason in the error's code or detail; anything else is another fault.
 *  UNPROVEN against a live expired agreement: the wording is the one
 *  notarytool and altool showed on 0.8.3. */
export function agreementBlocked(status, body) {
  return status === 403 && /agreement/i.test(String(body ?? ""));
}

/** The build a run uploaded, among a version's builds. ios.yml passes the
 *  number it gave `tauri ios build`; Apple may store it as "1023" or as
 *  "0.8.4.1023". Without a number, the newest upload. */
export function pickBuild(builds, number) {
  const list = [...(builds ?? [])];
  if (number != null && number !== "") {
    const n = String(number);
    return list.find((b) => {
      const v = String(b.attributes?.version ?? "");
      return v === n || v.endsWith(`.${n}`);
    }) ?? null;
  }
  list.sort((a, b) => String(b.attributes?.uploadedDate ?? "").localeCompare(String(a.attributes?.uploadedDate ?? "")));
  return list[0] ?? null;
}

/** A build's state as one status row: { state, detail }, with the states
 *  release.mjs prints (done, running, waiting, failed, owner). */
export function buildState(build, betaDetail, inGroup) {
  if (!build) return { state: "waiting", detail: "Apple has no build of this version yet" };
  const p = build.attributes?.processingState;
  const v = build.attributes?.version;
  if (p === "PROCESSING") return { state: "running", detail: `build ${v} processing at Apple` };
  if (p === "FAILED" || p === "INVALID") return { state: "failed", detail: `build ${v} ${p.toLowerCase()} at Apple` };
  if (build.attributes?.usesNonExemptEncryption == null) return { state: "owner", detail: `build ${v}: export compliance unanswered in App Store Connect` };
  const ext = betaDetail?.attributes?.externalBuildState;
  if (ext === "IN_BETA_TESTING") return { state: "done", detail: `build ${v} with testers` };
  if (ext === "BETA_REJECTED") return { state: "failed", detail: `build ${v} rejected in beta review` };
  if (ext === "WAITING_FOR_BETA_REVIEW" || ext === "IN_BETA_REVIEW") return { state: "running", detail: `build ${v} ${ext.toLowerCase().replace(/_/g, " ")}` };
  if (!inGroup) return { state: "waiting", detail: `build ${v} processed, not in the beta group yet` };
  return { state: "waiting", detail: `build ${v} in the group, ${String(ext ?? "no beta state").toLowerCase().replace(/_/g, " ")}` };
}

/** What testers read under "what to test": the metainfo's paragraphs for
 *  this version as plain text, inside Apple's 4000 characters. Null when the
 *  metainfo has no entry for it. */
export function whatToTest(xml, version) {
  const esc = version.replace(/\./g, "\\.");
  const m = String(xml).match(new RegExp(`<release version="${esc}"[^>]*>([\\s\\S]*?)</release>`));
  if (!m) return null;
  const paras = [...m[1].matchAll(/<p>([\s\S]*?)<\/p>/g)].map((p) => p[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim());
  const ents = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
  const text = paras.join("\n\n").replace(/&(amp|lt|gt|quot|apos);/g, (e) => ents[e]);
  if (text.length <= 4000) return text;
  const cut = text.slice(0, 4000);
  return cut.slice(0, Math.max(cut.lastIndexOf("\n\n"), cut.lastIndexOf(". ") + 1));
}

export function ascClient(key, fetchImpl = fetch) {
  const call = async (method, path, body) => {
    const res = await fetchImpl(path.startsWith("http") ? path : `${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${ascJwt(key)}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text, json: () => (text ? JSON.parse(text) : {}) };
  };
  const must = async (method, path, body) => {
    const r = await call(method, path, body);
    if (agreementBlocked(r.status, r.text)) throw new Error("Apple refused the key: an agreement is missing or expired. Accept it at developer.apple.com/account and in App Store Connect, Business.");
    if (!r.ok) throw new Error(`${method} ${path.split("?")[0]} answered ${r.status}: ${r.text.slice(0, 400)}`);
    return r.json();
  };
  return { call, must };
}

async function appId(must, bundle) {
  const apps = await must("GET", `/apps?filter[bundleId]=${encodeURIComponent(bundle)}&limit=1`);
  const id = apps.data?.[0]?.id;
  if (!id) throw new Error(`App Store Connect has no app with bundle id ${bundle}`);
  return id;
}

async function buildsOf(must, app, version) {
  const r = await must("GET", `/builds?filter[app]=${app}&filter[preReleaseVersion.version]=${encodeURIComponent(version)}&limit=50`);
  return r.data ?? [];
}

/** The newest build of a version, its beta state and the App Store state, as
 *  status rows. Used by `release status`. */
export async function ascRows(key, version, opts = {}) {
  const { must } = ascClient(key, opts.fetch);
  const bundle = opts.bundle ?? process.env.ASC_BUNDLE_ID ?? "app.shizumu.Shizumu";
  const groupName = opts.group ?? process.env.ASC_BETA_GROUP ?? "public beta";
  const app = await appId(must, bundle);
  const build = pickBuild(await buildsOf(must, app, version));
  let detail = null, inGroup = false;
  if (build) {
    detail = (await must("GET", `/builds/${build.id}/buildBetaDetail`)).data ?? null;
    // Apple refuses GET /builds/{id}/betaGroups (the relationship allows only
    // create and delete), so the groups are filtered by the build instead.
    const groups = (await must("GET", `/betaGroups?filter[builds]=${build.id}&limit=50`)).data ?? [];
    inGroup = groups.some((g) => g.attributes?.name === groupName);
  }
  const rows = [{ what: "testflight", ...buildState(build, detail, inGroup) }];
  const store = (await must("GET", `/apps/${app}/appStoreVersions?filter[versionString]=${encodeURIComponent(version)}&filter[platform]=IOS&limit=1`)).data?.[0];
  const st = store?.attributes?.appVersionState ?? store?.attributes?.appStoreState;
  rows.push(!store ? { what: "app store", state: "waiting", detail: "no App Store version made for it (only needed for a public release)" }
    : { what: "app store", state: /READY_FOR_(SALE|DISTRIBUTION)/.test(st) ? "done" : /REJECTED/.test(st) ? "failed" : "running", detail: String(st).toLowerCase().replace(/_/g, " ") });
  return rows;
}

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[++i];
    else out._.push(argv[i]);
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const a = args(process.argv.slice(2));
  const cmd = a._[0];
  const key = loadAscKey();
  if (!key) { console.error("asc: set ASC_KEY_ID, ASC_ISSUER_ID and ASC_PRIVATE_KEY or ASC_KEY_PATH"); process.exit(2); }
  const { call, must } = ascClient(key);
  const bundle = process.env.ASC_BUNDLE_ID || "app.shizumu.Shizumu";

  if (cmd === "agreements") {
    const r = await call("GET", `/apps?filter[bundleId]=${encodeURIComponent(bundle)}&limit=1`);
    if (agreementBlocked(r.status, r.text)) {
      console.error("✗ Apple refuses the key: an agreement is missing or expired.\n  Accept it at https://developer.apple.com/account and in App Store Connect, Business.");
      process.exit(1);
    }
    if (!r.ok) { console.error(`? App Store Connect answered ${r.status}; agreements unknown`); process.exit(3); }
    console.log("✓ Apple takes the key; no agreement is blocking it");
    return;
  }

  if (cmd === "status") {
    for (const r of await ascRows(key, a.version)) console.log(`${r.state}\t${r.what}\t${r.detail}`);
    return;
  }

  if (cmd === "testflight") {
    if (!a.version) throw new Error("testflight needs --version");
    const app = await appId(must, bundle);
    const groupName = process.env.ASC_BETA_GROUP || "public beta";
    // Apple lists an upload some minutes after altool returns, then processes
    // it for up to half an hour.
    let build = null;
    for (let i = 0; i < 60; i++) {
      build = pickBuild(await buildsOf(must, app, a.version), a.build);
      if (build && build.attributes.processingState !== "PROCESSING") break;
      console.log(build ? `build ${build.attributes.version} processing…` : "waiting for Apple to list the upload…");
      await sleep(60_000);
    }
    if (!build) throw new Error(`Apple never listed build ${a.build ?? "(newest)"} of ${a.version}`);
    if (build.attributes.processingState !== "VALID") throw new Error(`build ${build.attributes.version} is ${build.attributes.processingState} at Apple`);
    console.log(`build ${build.attributes.version} processed`);

    if (build.attributes.usesNonExemptEncryption == null) {
      // Answering this for the owner would be a legal statement made by a
      // script. It is asked once per build unless Info.plist answers it.
      console.error(`→ build ${build.attributes.version} needs its export compliance answered in App Store Connect (TestFlight, the build). Then run:\n  node scripts/release/asc.mjs testflight --version ${a.version} --build ${a.build ?? ""}`);
      process.exit(4);
    }

    const text = a.metainfo ? whatToTest(readFileSync(a.metainfo, "utf8"), a.version) : null;
    if (a.metainfo && !text) console.log(`the metainfo has no entry for ${a.version}; "what to test" left as it is`);
    if (text) {
      const locs = (await must("GET", `/builds/${build.id}/betaBuildLocalizations`)).data ?? [];
      const en = locs.find((l) => /^en/.test(l.attributes?.locale ?? ""));
      if (en) await must("PATCH", `/betaBuildLocalizations/${en.id}`, { data: { type: "betaBuildLocalizations", id: en.id, attributes: { whatsNew: text } } });
      else await must("POST", "/betaBuildLocalizations", { data: { type: "betaBuildLocalizations", attributes: { locale: "en-US", whatsNew: text }, relationships: { build: { data: { type: "builds", id: build.id } } } } });
      console.log("what to test set from the metainfo");
    }

    const groups = (await must("GET", `/betaGroups?filter[app]=${app}&filter[name]=${encodeURIComponent(groupName)}&limit=1`)).data ?? [];
    if (!groups[0]) throw new Error(`no TestFlight group named "${groupName}" (ASC_BETA_GROUP)`);
    await must("POST", `/betaGroups/${groups[0].id}/relationships/builds`, { data: [{ type: "builds", id: build.id }] });
    console.log(`added to "${groupName}"`);

    const sub = await call("POST", "/betaAppReviewSubmissions", { data: { type: "betaAppReviewSubmissions", relationships: { build: { data: { type: "builds", id: build.id } } } } });
    if (sub.ok) console.log("submitted for beta review; testers get it when Apple passes it, usually within a day");
    else if (sub.status === 409 || sub.status === 422) console.log(`beta review not submitted again: ${sub.text.slice(0, 300)}`);
    else throw new Error(`beta review submission answered ${sub.status}: ${sub.text.slice(0, 300)}`);
    return;
  }

  console.error("usage: asc.mjs <agreements|status|testflight> [--version x.y.z] [--build n] [--metainfo file]");
  process.exit(2);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`asc: ${e.message}`); process.exit(1); });
}
