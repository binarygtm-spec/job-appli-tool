#!/usr/bin/env node
/**
 * Send an APPROVED batch of application emails through one applicant's Relevance Gmail tool.
 * The batch file is written by Claude after the user approves it (relevance/batches/<name>.json):
 *   { "applicant": "<User Email ID>", "approved_by_user_at": "...", "emails": [ { name, to, email_status, subject, html } ] }
 * The token is read from ../.env (RELEVANCE_AUTH_TOKEN) and never printed.
 *
 *   node relevance/send_batch.mjs relevance/batches/L004.json --first   # send only the first email (account check)
 *   node relevance/send_batch.mjs relevance/batches/L004.json --rest    # send the remaining emails
 *   node relevance/send_batch.mjs relevance/batches/L004.json           # send all not yet sent
 *
 * Results: relevance/output/sent-<batch>.json (status, Gmail message id, From: line per email).
 * Emails already in that results file with ok=true are never sent twice.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(here, "..", ".env");
for (const line of (fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
let TOKEN = (process.env.RELEVANCE_AUTH_TOKEN || "").trim();
if (TOKEN.startsWith("sk-")) TOKEN = `87c83726-444b-5ecb-bb93-f48503484fa5:${TOKEN}`;
const REGION = process.env.RELEVANCE_REGION || "d7b62b";
if (!/^[0-9a-f-]{36}:sk-/.test(TOKEN)) { console.error("❌ RELEVANCE_AUTH_TOKEN missing or malformed in .env"); process.exit(1); }

const args = process.argv.slice(2);
const file = args.find((a) => a.endsWith(".json"));
if (!file) { console.error("Give the batch file, e.g. relevance/batches/L004.json"); process.exit(1); }
const batch = JSON.parse(fs.readFileSync(path.resolve(file), "utf8"));
const senders = JSON.parse(fs.readFileSync(path.join(here, "senders.json"), "utf8")).senders;
const me = senders[batch.applicant];
if (!me) { console.error(`❌ ${batch.applicant} is not in senders.json`); process.exit(1); }
if (!batch.approved_by_user_at) { console.error("❌ Batch has no approved_by_user_at. Not sending."); process.exit(1); }

const outDir = path.join(here, "output");
fs.mkdirSync(outDir, { recursive: true });
const resultsFile = path.join(outDir, `sent-${path.basename(file, ".json")}.json`);
const results = fs.existsSync(resultsFile) ? JSON.parse(fs.readFileSync(resultsFile, "utf8")) : [];
const alreadySent = new Set(results.filter((r) => r.ok).map((r) => r.to.toLowerCase()));

function problems(e) {
  const p = [];
  if (/\{\{[A-Z_]+\}\}/.test(e.html)) p.push("unfilled {{placeholder}}");
  if (/resume attached|attached (my|the) resume/i.test(e.html)) p.push('says "resume attached"');
  if (!e.html.includes(me.name)) p.push("applicant signature missing");
  for (const [email, other] of Object.entries(senders)) {
    if (email === batch.applicant) continue;
    for (const mk of [email, ...(other.identity_markers || [])]) if (e.html.toLowerCase().includes(mk.toLowerCase())) p.push(`contains another applicant's detail: ${mk}`);
  }
  return p;
}

let queue = batch.emails.filter((e) => !alreadySent.has(e.to.toLowerCase()));
if (args.includes("--first")) queue = queue.slice(0, 1);
if (!queue.length) { console.log("Nothing left to send in this batch."); process.exit(0); }

for (const e of queue) {
  const bad = problems(e);
  if (bad.length) { console.log(`⛔ BLOCKED ${e.to}: ${bad.join("; ")}`); results.push({ ...pick(e), ok: false, blocked: bad, at: new Date().toISOString() }); continue; }
  process.stdout.write(`→ ${e.name} <${e.to}> … `);
  const res = await fetch(`https://api-${REGION}.stack.tryrelevance.com/latest/studios/${me.gmail}/trigger_limited`, {
    method: "POST",
    headers: { Authorization: TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ project: TOKEN.split(":")[0], params: { email: e.to, subjectline: e.subject, email_body: e.html } }),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
  const o = json.output || {};
  const from = (String(o.raw_email || "").match(/^From:.*$/m) || [""])[0];
  const id = o.gmail_message_id || o.id || o.message_id || "";
  const ok = res.status === 200 && !json.errors?.length && !!(id || o.raw_email);
  console.log(ok ? `sent ✅ ${from} (msg ${id})` : `FAILED ❌ HTTP ${res.status} ${JSON.stringify(json.errors || json.message || json.raw || o).slice(0, 200)}`);
  results.push({ ...pick(e), ok, http: res.status, gmail_message_id: id, from, at: new Date().toISOString() });
  fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2));
  await new Promise((r) => setTimeout(r, 1500));
}
fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2));
console.log(`\nSaved results to ${path.relative(process.cwd(), resultsFile)}. Tell Claude it's done.`);

function pick(e) { return { name: e.name, to: e.to, email_status: e.email_status, subject: e.subject }; }
