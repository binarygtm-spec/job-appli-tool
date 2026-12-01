#!/usr/bin/env node
/**
 * Scrape LinkedIn profile + latest posts for a list of people via Relevance AI,
 * and save everything to one JSON file that Claude reads for the research stage.
 * The token is read from ../.env (RELEVANCE_AUTH_TOKEN) and never printed.
 *
 *   node relevance/research_people.mjs --job L004 https://www.linkedin.com/in/a/ https://www.linkedin.com/in/b/ ...
 *   node relevance/research_people.mjs --test        # just checks the token works
 *
 * Output: relevance/output/research-<job>-<timestamp>.json
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
for (const line of (fs.existsSync(path.join(here, "..", ".env")) ? fs.readFileSync(path.join(here, "..", ".env"), "utf8") : "").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
let TOKEN = (process.env.RELEVANCE_AUTH_TOKEN || "").trim();
const PROJECT_DEFAULT = "87c83726-444b-5ecb-bb93-f48503484fa5";
if (TOKEN.startsWith("sk-")) TOKEN = `${PROJECT_DEFAULT}:${TOKEN}`;
const REGION = process.env.RELEVANCE_REGION || "d7b62b";
const PROFILE = "2749eab9-a468-4a82-8027-e294f26e6de8";
const POSTS = "c0805467-59e2-4848-8fcc-f7996dd969a7";

const argv = process.argv.slice(2);
const test = argv.includes("--test");
const ji = argv.indexOf("--job");
const job = ji >= 0 ? argv[ji + 1] : "job";
const urls = argv.filter((a, i) => a.startsWith("http") && i !== ji + 1);

if (!/^[0-9a-f-]{36}:sk-/.test(TOKEN)) {
  console.error("❌ RELEVANCE_AUTH_TOKEN in ~/job-appli-tool/.env is missing or not in the form project_id:sk-…");
  process.exit(1);
}

async function run(toolId, params) {
  const res = await fetch(`https://api-${REGION}.stack.tryrelevance.com/latest/studios/${toolId}/trigger_limited`, {
    method: "POST",
    headers: { Authorization: TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ project: TOKEN.split(":")[0], params }),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
  return { http: res.status, output: json.output ?? null, error: res.ok ? (json.errors?.length ? json.errors : null) : (json.message || json.raw || json) };
}

if (test) {
  const r = await run(PROFILE, { linkedin_url: "https://www.linkedin.com/in/lazimabedali/" });
  if (r.http === 200 && r.output?.data) console.log(`✅ Relevance key works (project ${TOKEN.split(":")[0].slice(0, 8)}…, region ${REGION}).`);
  else console.log(`❌ Relevance call failed: HTTP ${r.http} — ${JSON.stringify(r.error).slice(0, 300)}`);
  process.exit(r.http === 200 ? 0 : 1);
}
if (!urls.length) { console.error("Give one or more LinkedIn profile URLs."); process.exit(1); }

const out = [];
for (const url of urls) {
  process.stdout.write(`… ${url} `);
  const [p, q] = await Promise.all([run(PROFILE, { linkedin_url: url }), run(POSTS, { linkedin_url: url })]);
  const ok = p.http === 200 && p.output?.status === 200;
  const nPosts = Array.isArray(q.output?.data) ? q.output.data.length : 0;
  console.log(ok ? `✓ profile, ${nPosts} posts` : `⚠ profile HTTP ${p.http} ${JSON.stringify(p.output?.message || p.error || "").slice(0, 120)}`);
  out.push({ url, profile: p.output?.data ?? null, profile_error: ok ? null : (p.output?.message || p.error), posts: Array.isArray(q.output?.data) ? q.output.data.slice(0, 10) : [] });
}
const dir = path.join(here, "output"); fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `research-${job}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
fs.writeFileSync(file, JSON.stringify(out, null, 2));
console.log(`\nSaved → ${file}`);
