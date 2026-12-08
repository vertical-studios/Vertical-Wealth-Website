// VERTICAL FAMILY SHELL: Lighthouse gate, identical in every site repo.
// Every audited page must score 90 or better in Performance, Accessibility, Best Practices
// and SEO, on mobile and on desktop. Exits 1 if any score is under 90, so it can gate a push.
//
//   npm run lighthouse                    after `npm run build`: the home page, every page changed
//                                         against origin/main, and the nav pages when a site-wide
//                                         file changed (shell, styles, settings, layout, config)
//   npm run lighthouse -- /team /work     the home page plus these paths
//   npm run lighthouse -- --all           every built page (slow: a few minutes per site)
//   npm run lighthouse -- --live          Google PageSpeed Insights against the live site, same pages.
//                                         Needs PAGESPEED_API_KEY (or a key the network adds for
//                                         www.googleapis.com); --url=https://... overrides the address.
//
// Pages whose content file sets "noindex": true (thank-you pages) are kept out of search on
// purpose, so their SEO score leaves out the "blocked from indexing" audit and is marked *.
// Any other page that is blocked from indexing still fails.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";

const MIN = 90;
const LIGHTHOUSE = "lighthouse@13.6.0";
const CATEGORIES = ["performance", "accessibility", "best-practices", "seo"];
const SHORT = { performance: "Perf", accessibility: "A11y", "best-practices": "BP", seo: "SEO" };
// Live builds until each real domain leaves Squarespace. Update when a domain goes live.
const LIVE = {
  "vertical-life-site": "https://vertical-life-website.vercel.app",
  "vertical-immersive-site": "https://vertical-immersive-website.vercel.app",
  "vertical-wealth-site": "https://vertical-wealth-website.vercel.app",
  "vertical-studios-site": "https://vertical-studios-website.vercel.app",
};

const args = process.argv.slice(2);
const live = args.includes("--live");
const all = args.includes("--all");

// Clean paths of pages that are noindex on purpose, from their content files.
const NOINDEX = new Set(
  (fs.existsSync("content/pages") ? fs.readdirSync("content/pages") : [])
    .filter((f) => f.endsWith(".json"))
    .filter((f) => { try { return JSON.parse(fs.readFileSync(path.join("content/pages", f), "utf8")).noindex === true; } catch { return false; } })
    .map((f) => (f === "home.json" ? "/" : `/${f.replace(/\.json$/, "")}`)),
);

// Node's fetch ignores HTTPS_PROXY unless asked; cloud sandboxes route through one.
if (live && (process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY) {
  const child = spawn(process.execPath, process.argv.slice(1), { stdio: "inherit", env: { ...process.env, NODE_USE_ENV_PROXY: "1", NODE_NO_WARNINGS: "1" } });
  child.on("exit", (code) => process.exit(code ?? 1));
} else {
  main().catch((e) => { console.error(e.message || e); process.exit(1); });
}

function git(...a) {
  try { return execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean); }
  catch { return []; }
}

// Clean paths ("/", "/team", "/blog/post"): local runs add .html, live runs use them as is.
function pagesToAudit() {
  const pages = new Set(["/"]);
  for (const a of args) if (a.startsWith("/")) pages.add(a.replace(/\.html$/, "").replace(/(.)\/$/, "$1"));
  if (all) {
    const dist = "dist/client";
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]);
    for (const f of walk(dist)) {
      const rel = "/" + path.relative(dist, f).split(path.sep).join("/");
      if (!rel.endsWith(".html") || /^\/(404|admin|tina-island)/.test(rel)) continue;
      pages.add(rel === "/index.html" ? "/" : rel.replace(/\.html$/, ""));
    }
    return [...pages];
  }
  const changed = new Set([
    ...git("diff", "--name-only", "origin/main...HEAD"),
    ...git("diff", "--name-only", "HEAD"),
    ...git("ls-files", "--others", "--exclude-standard"),
  ]);
  let siteWide = false;
  for (const f of changed) {
    let m;
    if ((m = f.match(/^content\/pages\/(.+)\.json$/))) pages.add(m[1] === "home" ? "/" : `/${m[1]}`);
    else if ((m = f.match(/^content\/posts\/(.+)\.mdx?$/))) pages.add(`/blog/${m[1]}`);
    else if (/^(src\/|public\/|content\/settings\/|astro\.config|vercel\.json|package)/.test(f)) siteWide = true;
  }
  if (siteWide) {
    // A shell, style or settings change can move every page: sample the pages the nav links to.
    const site = JSON.parse(fs.readFileSync("content/settings/site.json", "utf8"));
    const hrefs = (site.nav || []).flatMap((n) => [n.href, ...(n.links || []).map((l) => l.href)]);
    for (const h of hrefs) {
      if (pages.size >= 8) break;
      if (h && h.startsWith("/") && !h.includes("#")) pages.add(h.replace(/(.)\/$/, "$1"));
    }
  }
  return [...pages];
}

async function main() {
  const pages = pagesToAudit();
  const results = live ? await runLive(pages) : await runLocal(pages);
  let failed = 0, errored = 0, adjusted = false;
  console.log("");
  for (const r of results) {
    if (r.error) { errored++; console.log(`FAIL  ${r.form.padEnd(7)} ${r.page}  ${r.error}`); continue; }
    const low = CATEGORIES.filter((c) => r.scores[c] < MIN);
    if (low.length) failed++;
    if (r.noindex) adjusted = true;
    const cells = CATEGORIES.map((c) => `${SHORT[c]} ${String(r.scores[c]).padStart(3)}${c === "seo" && r.noindex ? "*" : ""}`).join("  ");
    console.log(`${low.length ? "FAIL" : "ok  "}  ${r.form.padEnd(7)} ${cells}  ${r.page}`);
    for (const c of low) for (const a of r.weak[c] || []) console.log(`        ${SHORT[c]}: ${a}`);
    if (low.length && r.report) console.log(`        full report: ${r.report}`);
  }
  if (adjusted) console.log(`\n* noindex on purpose (its content file sets "noindex": true), so SEO leaves out "blocked from indexing".`);
  if (failed) console.log(`\n${failed} of ${results.length} runs scored under ${MIN} in at least one category. Fix them before you push.`);
  if (errored) console.log(`\n${errored} of ${results.length} runs could not be scored (see the reasons above). An unscored page is not a pass.`);
  if (!failed && !errored) console.log(`\nAll ${results.length} runs scored ${MIN} or better in every category.`);
  process.exit(failed || errored ? 1 : 0);
}

// The audits that cost the most points in a category, for the failure report.
function weakAudits(lhr, cat, skip = []) {
  return (lhr.categories[cat]?.auditRefs || [])
    .filter((ref) => !skip.includes(ref.id) && ref.weight > 0 && lhr.audits[ref.id]?.score !== null && lhr.audits[ref.id]?.score < 0.9)
    .sort((a, b) => b.weight * (1 - lhr.audits[b.id].score) - a.weight * (1 - lhr.audits[a.id].score))
    .slice(0, 4)
    .map((ref) => lhr.audits[ref.id].title);
}

// A category score recomputed the way Lighthouse does (weighted mean of scored audits), minus `skip`.
function scoreWithout(lhr, cat, skip) {
  let sum = 0, weight = 0;
  for (const ref of lhr.categories[cat]?.auditRefs || []) {
    const a = lhr.audits[ref.id];
    if (skip.includes(ref.id) || !ref.weight || a?.score == null || ["notApplicable", "manual", "informative"].includes(a.scoreDisplayMode)) continue;
    sum += ref.weight * a.score; weight += ref.weight;
  }
  return weight ? Math.round((sum / weight) * 100) : 0;
}

function summarize(lhr, page, form) {
  const scores = {}, weak = {};
  const noindex = NOINDEX.has(page);
  for (const c of CATEGORIES) {
    const skip = c === "seo" && noindex ? ["is-crawlable"] : [];
    scores[c] = skip.length ? scoreWithout(lhr, c, skip) : Math.round((lhr.categories[c]?.score ?? 0) * 100);
    if (scores[c] < MIN) weak[c] = weakAudits(lhr, c, skip);
  }
  let report;
  if (CATEGORIES.some((c) => scores[c] < MIN)) {
    report = path.join(os.tmpdir(), `lighthouse-${form}${page === "/" ? "-home" : page.replace(/\W+/g, "-")}.json`);
    fs.writeFileSync(report, JSON.stringify(lhr));
  }
  return { page, form, scores, weak, report, noindex };
}

async function runLocal(pages) {
  if (!fs.existsSync("dist/server/entry.mjs")) throw new Error("No build found. Run `npm run build` first.");
  const port = String(4400 + Math.floor(Math.random() * 400));
  const server = spawn(process.execPath, ["dist/server/entry.mjs"], { env: { ...process.env, PORT: port, HOST: "127.0.0.1" }, stdio: "ignore" });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; ; i++) {
      try { if ((await fetch(base + "/")).ok) break; } catch {}
      if (i > 60) throw new Error("The built site did not start on " + base);
      await new Promise((r) => setTimeout(r, 500));
    }
    const env = { ...process.env };
    if (!env.CHROME_PATH && fs.existsSync("/opt/pw-browsers/chromium")) env.CHROME_PATH = "/opt/pw-browsers/chromium";
    const results = [];
    for (const page of pages) {
      // The local server wants file URLs (/team.html); Vercel serves clean ones.
      const url = base + (page === "/" ? "/" : `${page}.html`);
      for (const form of ["mobile", "desktop"]) {
        process.stdout.write(`Lighthouse ${form} ${page} ... `);
        try {
          const out = execFileSync("npx", ["--yes", LIGHTHOUSE, url, "--quiet", "--output=json", "--output-path=stdout",
            `--only-categories=${CATEGORIES.join(",")}`,
            process.platform === "win32" ? '--chrome-flags="--headless=new"' : "--chrome-flags=--headless=new --no-sandbox",
            ...(form === "desktop" ? ["--preset=desktop"] : [])],
            { env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
          results.push(summarize(JSON.parse(out), page, form));
          console.log("done");
        } catch (e) {
          console.log("error");
          results.push({ page, form, error: String(e.stderr || e.message).trim().split("\n").pop() });
        }
      }
    }
    return results;
  } finally {
    server.kill();
  }
}

async function runLive(pages) {
  const name = JSON.parse(fs.readFileSync("package.json", "utf8")).name;
  const base = (args.find((a) => a.startsWith("--url="))?.slice(6) || process.env.LIGHTHOUSE_URL || LIVE[name] || "").replace(/\/$/, "");
  if (!base) throw new Error("No live address for this site. Pass --url=https://...");
  const key = process.env.PAGESPEED_API_KEY;
  const run = async (page, form) => {
    const q = new URLSearchParams({ url: base + page, strategy: form });
    for (const c of CATEGORIES) q.append("category", c.toUpperCase().replace("-", "_"));
    if (key) q.set("key", key);
    try {
      const res = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${q}`);
      const body = await res.json();
      if (!res.ok) {
        const hint = res.status === 429 && !key ? " Google needs an API key: set PAGESPEED_API_KEY (Google Cloud, PageSpeed Insights API)." : "";
        return { page, form, error: `PageSpeed Insights ${res.status}: ${body.error?.message || ""}`.slice(0, 200) + hint };
      }
      return summarize(body.lighthouseResult, page, form);
    } catch (e) {
      return { page, form, error: `PageSpeed Insights unreachable: ${e.cause?.code || e.message}` };
    }
  };
  console.log(`PageSpeed Insights on ${base} (${pages.length} pages, mobile and desktop)...`);
  const results = [];
  for (const page of pages) results.push(...(await Promise.all([run(page, "mobile"), run(page, "desktop")])));
  return results;
}
