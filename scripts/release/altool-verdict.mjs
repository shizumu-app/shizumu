// Did App Store Connect take the upload? ios.yml's TestFlight step asks this
// of altool's JSON answer instead of trusting its exit code: on 0.8.3's tag
// run the step passed while Apple received nothing (an expired agreement).
//
//   node scripts/release/altool-verdict.mjs <altool-output.json>
//
// Prints Apple's own words (never the request) and exits 1 unless the answer
// says plainly that the upload was taken.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The first JSON object in altool's output, or null. */
function answerIn(text) {
  const s = String(text ?? "");
  const at = s.indexOf("{");
  if (at < 0) return null;
  try { return JSON.parse(s.slice(at, s.lastIndexOf("}") + 1)); } catch { return null; }
}

/** altool's output -> { ok, lines }: ok only for a plain success with no product error. */
export function altoolVerdict(text) {
  const a = answerIn(text);
  const errors = Array.isArray(a?.["product-errors"]) ? a["product-errors"] : [];
  if (errors.length) {
    const lines = errors.map((e) => {
      const info = e?.userInfo ?? {};
      const words = [info.NSLocalizedDescription ?? e?.message, info.NSLocalizedFailureReason].filter(Boolean).join(" ");
      return `Apple refused the upload (${e?.code ?? "no code"}): ${words || "no reason given"}`;
    });
    if (lines.some((l) => /agreement/i.test(l))) lines.push("An agreement is pending: accept it in App Store Connect, Business, then run the tag again.");
    return { ok: false, lines };
  }
  if (a && typeof a["success-message"] === "string") return { ok: true, lines: [`Apple took the upload: ${a["success-message"]}`] };
  return { ok: false, lines: ["altool gave no clear answer: no success message and no product error, so the upload is not taken as done. Check App Store Connect, TestFlight."] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let text = "";
  try { text = readFileSync(process.argv[2], "utf8"); } catch (err) { text = ""; console.error(`could not read ${process.argv[2]}: ${err.message}`); }
  const v = altoolVerdict(text);
  for (const l of v.lines) console.log(l);
  process.exit(v.ok ? 0 : 1);
}
