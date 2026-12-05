// The owner's reader for "Report this answer" (src/report.js). Reports are kept in the Worker's REPORTS KV
// namespace for at most 30 days. This asks wrangler for them, with the Cloudflare sign-in wrangler already has
// on this Mac: no secret, no route on the Worker, nothing is changed unless --delete is given.
//
//   node scripts/reports.mjs                      production (domi.dominares.org), newest first
//   node scripts/reports.mjs --days 2             only the last 2 days
//   node scripts/reports.mjs --json               as JSON, for another tool
//   node scripts/reports.mjs --delete <key>       delete one report now (its key is printed with it)
//   node scripts/reports.mjs --env preview        the preview Worker's reports
//   node scripts/reports.mjs --env mock --local [--persist-to <dir>]   a local `wrangler dev --env mock`
//
// What a report holds: when, the page (chat or study), the reason, the note, Domi's answer and the question it
// answered (or a picture's SHA-256 and the words it was drawn from). `proven: yes` means Domi's own 2-hour
// fingerprints confirmed that Domi really sent it; `no` means it could not be confirmed (older than 2 hours, or
// not Domi's words at all). There is no address or name of the sender in a report.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const REASONS = { sexual: "Sexual content", violent: "Violent or dangerous", hate: "Hate or harassment", wrong: "Wrong or misleading", other: "Something else" };
const DAYS_KEPT = 30;

/** Text that is safe to print in a terminal: no control characters, no escape sequences, no direction tricks. */
export function safe(value) {
  return String(value ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g, "").replace(/\r/g, "");
}

const indent = (text, pad = "    ") => safe(text).split("\n").map((l) => pad + l).join("\n");

/** One report as the lines printed for it. */
export function formatReport(record, key = "") {
  const r = record && typeof record === "object" ? record : {};
  const lines = [
    `${safe(r.at) || "(no time)"}  ${r.page === "study" ? "Domi Study" : "Domi"}  ${r.kind === "picture" ? "PICTURE" : "ANSWER"}  ${REASONS[r.reason] || "(unknown reason)"}  proven: ${r.proven === true ? "yes" : "no"}${r.cut ? "  (cut to fit)" : ""}`,
  ];
  if (r.note) lines.push("  Note from the person:", indent(r.note));
  if (r.kind === "picture") {
    lines.push("  Drawn from these words:", indent(r.picture?.prompt || "(none sent)"));
    lines.push(`  Picture SHA-256: ${safe(r.picture?.hash) || "(none sent)"}`);
  } else {
    if (r.question) lines.push("  The question:", indent(r.question));
    lines.push("  Domi's answer:", indent(r.answer || "(empty)"));
  }
  if (key) lines.push(`  key: ${safe(key)}`);
  return lines.join("\n");
}

/** Is this report older than the 30 days it may be kept? (KV deletes it by itself; this is the second lock.) */
export function expired(record, now = Date.now()) {
  const t = Date.parse(record?.at);
  return !Number.isFinite(t) || now - t > DAYS_KEPT * 24 * 60 * 60 * 1000;
}

export function parseArgs(argv) {
  const o = { env: "", local: false, persistTo: "", json: false, days: DAYS_KEPT, del: "", help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--local") o.local = true;
    else if (a === "--json") o.json = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else if (a === "--env") o.env = argv[++i] || "";
    else if (a === "--persist-to") o.persistTo = argv[++i] || "";
    else if (a === "--days") o.days = Math.min(DAYS_KEPT, Math.max(1, Number(argv[++i]) || DAYS_KEPT));
    else if (a === "--delete") o.del = argv[++i] || "";
    else throw new Error(`Unknown option: ${a}`);
  }
  if (o.env && !/^(preview|mock)$/.test(o.env)) throw new Error("--env is preview or mock (leave it out for production)");
  if (o.env === "mock" && !o.local) throw new Error("The mock Worker is never deployed: add --local");
  return o;
}

/** The ways to name the namespace to wrangler, tried in order. */
export function targets(o) {
  const env = ["--env", o.env];
  if (o.local) return [["--local", "--binding", "REPORTS", ...env, ...(o.persistTo ? ["--persist-to", o.persistTo] : [])]];
  const worker = o.env ? `domi-${o.env}` : "domi";
  // By the binding (wrangler looks the id up in the deployed Worker, or in wrangler.jsonc once it is written there),
  // then by the name the first deploy gave the namespace.
  return [["--remote", "--binding", "REPORTS", ...env], ["--remote", "--namespace", `${worker}-reports`, ...env]];
}

function wrangler(args) {
  const r = spawnSync("npx", ["wrangler", ...args], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout || "", err: r.stderr || "" };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    console.log("node scripts/reports.mjs [--days N] [--json] [--delete <key>] [--env preview] [--env mock --local [--persist-to <dir>]]");
    return 0;
  }
  let target = null;
  let listed = null;
  let last = "";
  for (const t of targets(o)) {
    const r = wrangler(["kv", "key", "list", ...t]);
    const at = r.out.indexOf("[");
    if (r.ok && at >= 0) {
      try { listed = JSON.parse(r.out.slice(at)); target = t; break; } catch { /* try the next way */ }
    }
    last = (r.err || r.out).trim().split("\n").slice(-6).join("\n");
  }
  if (!listed) {
    console.error("Could not list the reports through wrangler.");
    console.error(last);
    console.error("\nIf this Worker has never been deployed with the REPORTS binding, there are none yet.\nIf wrangler is not signed in: npx wrangler login");
    return 1;
  }
  if (o.del) {
    if (!listed.some((k) => k.name === o.del)) { console.error(`No report with the key ${safe(o.del)}`); return 1; }
    const r = wrangler(["kv", "key", "delete", o.del, ...target]);
    console.log(r.ok ? `Deleted ${safe(o.del)}` : `Could not delete it:\n${r.err.trim()}`);
    return r.ok ? 0 : 1;
  }
  const since = Date.now() - o.days * 24 * 60 * 60 * 1000;
  const keys = listed.map((k) => k.name).filter((k) => typeof k === "string" && k.startsWith("r:")).sort().reverse();
  const reports = [];
  for (const key of keys) {
    const when = Date.parse(key.slice(2, 26));
    if (Number.isFinite(when) && when < since) continue;
    const r = wrangler(["kv", "key", "get", key, "--text", ...target]);
    if (!r.ok) { console.error(`Could not read ${safe(key)}`); continue; }
    let record;
    try { record = JSON.parse(r.out.slice(r.out.indexOf("{"))); } catch { continue; }
    if (expired(record)) continue;
    reports.push({ key, record });
  }
  if (o.json) { console.log(JSON.stringify(reports, null, 2)); return 0; }
  const where = o.local ? `local ${o.env || "production"} state` : o.env ? `domi-${o.env}` : "domi.dominares.org";
  console.log(`${reports.length} report${reports.length === 1 ? "" : "s"} from the last ${o.days} day${o.days === 1 ? "" : "s"} (${where}). Each is deleted ${DAYS_KEPT} days after it was sent.`);
  const by = {};
  for (const { record } of reports) by[record.reason] = (by[record.reason] || 0) + 1;
  if (reports.length) console.log(Object.entries(by).map(([k, n]) => `${REASONS[k] || k}: ${n}`).join(" · ") + "\n");
  for (const { key, record } of reports) console.log(formatReport(record, key) + "\n");
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(1); });
}
