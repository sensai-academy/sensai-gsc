import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GscClient, MAX_ROW_LIMIT, API_BASE } from "../dist/gsc/api.js";
import { computeRange, runExport, runCustomExport, runDemoExport } from "../dist/export.js";
import { generateDemo } from "../dist/demo.js";
import { readMeta, writeMeta } from "../dist/meta.js";
import { exportMetaKeys, json, mockFetch, tmp, writeServiceAccountKey } from "./helpers.mjs";

const mk = (rows) => rows.map((r) => ({ keys: r.keys, clicks: r.c ?? 1, impressions: r.i ?? 10, ctr: 0.1, position: 2.5 }));
const client = (fetchFn) => new GscClient({ getAccessToken: async () => "TOKEN", fetchFn, retryDelayMs: 0 });

test("paging: rowLimit 25000, startRow advances, stops on a short page", async () => {
  const pages = [
    mk(Array.from({ length: 25000 }, (_, i) => ({ keys: [`q${i}`] }))),
    mk(Array.from({ length: 25000 }, (_, i) => ({ keys: [`r${i}`] }))),
    mk(Array.from({ length: 7 }, (_, i) => ({ keys: [`s${i}`] }))),
  ];
  const f = mockFetch((_c, calls) => json({ rows: pages[calls.length - 1] }));
  const rows = await client(f).queryAll("sc-domain:a.com", { startDate: "2026-01-01", endDate: "2026-01-31", dimensions: ["query"] });
  assert.equal(rows.length, 50007);
  const bodies = f.calls.map((c) => JSON.parse(c.body));
  assert.deepEqual(bodies.map((b) => b.startRow), [0, 25000, 50000]);
  assert.ok(bodies.every((b) => b.rowLimit === MAX_ROW_LIMIT));
  assert.equal(f.calls[0].method, "POST");
  assert.equal(f.calls[0].url, `${API_BASE}/sites/sc-domain%3Aa.com/searchAnalytics/query`);
  assert.equal(f.calls[0].headers.Authorization, "Bearer TOKEN");
  assert.ok(f.calls.every((c) => c.signal instanceof AbortSignal));
});

test("paging: an exactly full last page triggers one more (empty) request", async () => {
  const f = mockFetch((_c, calls) => json(calls.length === 1 ? { rows: mk([{ keys: ["a"] }, { keys: ["b"] }]) } : {}));
  const rows = await client(f).queryAll("s", { startDate: "a", endDate: "b" }, 2);
  assert.equal(rows.length, 2);
  assert.equal(f.calls.length, 2);
});

test("paging: caps full pages without returning a partial export", async () => {
  const row = { clicks: 1, impressions: 2, ctr: 0.5, position: 1 };
  const g = client();
  let calls = 0;
  g.query = async (_site, req) => { calls++; return Array(req.rowLimit).fill(row); };
  const req = { startDate: "a", endDate: "b" };
  await assert.rejects(g.queryAll("s", req, 0), /invalid.*page size/);
  assert.equal(calls, 0);
  await assert.rejects(g.queryAll("s", req, 1), /export exceeded its safety limit/);
  assert.equal(calls, 100);
  calls = 0;
  await assert.rejects(g.queryAll("s", req), /export exceeded its safety limit/);
  assert.equal(calls, 11);
});

test("listSites / listSitemaps use GET on the documented URLs, site URL is encoded", async () => {
  const f = mockFetch((c) => (c.url.endsWith("/sites") ? json({ siteEntry: [{ siteUrl: "https://x.com/", permissionLevel: "siteOwner" }] }) : json({ sitemap: [{ path: "https://x.com/sitemap.xml" }] })));
  const g = client(f);
  assert.equal((await g.listSites())[0].siteUrl, "https://x.com/");
  assert.equal((await g.listSitemaps("https://x.com/"))[0].path, "https://x.com/sitemap.xml");
  assert.deepEqual(f.calls.map((c) => c.method), ["GET", "GET"]);
  assert.ok(f.calls.every((c) => c.signal instanceof AbortSignal));
  assert.equal(f.calls[1].url, `${API_BASE}/sites/https%3A%2F%2Fx.com%2F/sitemaps`);
});

test("API errors: disabled API, 403, retry on 429 then success", async () => {
  await assert.rejects(client(mockFetch(() => json({ error: { message: "Google Search Console API has not been used in project 1 before or it is disabled." } }, 403))).listSites(), /not enabled/);
  await assert.rejects(client(mockFetch(() => json({ error: { message: "User does not have sufficient permission" } }, 403))).listSites(), /no permission/);
  const f = mockFetch((_c, calls) => (calls.length < 3 ? json({ error: { message: "slow down" } }, 429) : json({ siteEntry: [] })));
  assert.deepEqual(await client(f).listSites(), []);
  assert.equal(f.calls.length, 3);
});

test("computeRange: end offset and inclusive length", () => {
  const now = new Date("2026-12-08T10:00:00Z");
  assert.deepEqual(computeRange(90, 3, now), { startDate: "2026-09-07", endDate: "2026-12-05" });
  assert.deepEqual(computeRange(1, 0, now), { startDate: "2026-12-08", endDate: "2026-12-08" });
  assert.throws(() => computeRange(0, 3, now), /--days/);
  assert.throws(() => computeRange(90, -1, now), /--end-offset/);
});

function exportFetch() {
  return mockFetch((c) => {
    if (c.url.endsWith("/sites")) return json({ siteEntry: [{ siteUrl: "sc-domain:a.com", permissionLevel: "siteFullUser" }] });
    const b = JSON.parse(c.body);
    const dims = b.dimensions ?? [];
    if (dims.length === 0) return json({ rows: [{ clicks: 1234, impressions: 99999, ctr: 0.0123, position: 8.1 }] });
    if (dims.join() === "query") return json({ rows: [{ keys: ["best, \"boots\""], clicks: 10, impressions: 100, ctr: 0.1, position: 3.456 }, { keys: ["=cmd"], clicks: 1, impressions: 50, ctr: 0.02, position: 9 }] });
    if (dims.join() === "page") return json({ rows: [{ keys: ["https://x.com/a"], clicks: 11, impressions: 150, ctr: 0.07, position: 4 }] });
    return json({ rows: [{ keys: ["best, \"boots\"", "https://x.com/a"], clicks: 10, impressions: 100, ctr: 0.1, position: 3.456 }] });
  });
}

test("export writes the three CSVs with exact columns, escaping, and a meta file that keeps existing fields", async () => {
  const dir = tmp();
  writeFileSync(path.join(dir, "data-placeholder"), "");
  const out = path.join(dir, "data");
  writeMeta(path.join(out, "gsc-meta.json"), { property: "sc-domain:a.com", mode: "own", permission_level: "siteOwner", checked_at: "2026-12-01T00:00:00Z", custom: "keep me", status: "skipped (mode=demo)" });
  const f = exportFetch();
  const s = await runExport({ gsc: client(f), property: "sc-domain:a.com", days: 90, endOffset: 3, outDir: "data", cwd: dir, authId: "oauth", now: new Date("2026-12-08T10:00:00Z") });
  assert.equal(s.total_clicks, 1234);
  const q = readFileSync(path.join(out, "gsc-queries.csv"), "utf8");
  assert.equal(q, `query,clicks,impressions,ctr,position\n"best, ""boots""",10,100,0.1,3.456\n'=cmd,1,50,0.02,9\n`);
  assert.equal(readFileSync(path.join(out, "gsc-pages.csv"), "utf8"), "page,clicks,impressions,ctr,position\nhttps://x.com/a,11,150,0.07,4\n");
  assert.equal(readFileSync(path.join(out, "gsc-query-page.csv"), "utf8"), `query,page,clicks,impressions,ctr,position\n"best, ""boots""",https://x.com/a,10,100,0.1,3.456\n`);
  assert.deepEqual(readdirSync(out).sort(), ["gsc-meta.json", "gsc-pages.csv", "gsc-queries.csv", "gsc-query-page.csv"]);
  // Golden bytes include the refreshed access provenance; the course CSVs are unchanged.
  const rawMeta = readFileSync(path.join(out, "gsc-meta.json"), "utf8");
  const note = ',\n  "anonymized_queries_note": "Google omits anonymized queries from query rows; whole-period totals may therefore exceed the sum of those rows."';
  assert.ok(rawMeta.includes(note));
  assert.equal(rawMeta.replace(note, "").replace(/sensai-gsc@\d+\.\d+\.\d+/, "sensai-gsc@VERSION"), `{
  "property": "sc-domain:a.com",
  "mode": "own",
  "permission_level": "siteFullUser",
  "checked_at": "2026-12-08T10:00:00.000Z",
  "custom": "keep me",
  "date_from": "2026-09-07",
  "date_to": "2026-12-05",
  "data_state": "final",
  "search_type": "web",
  "retrieved_at": "2026-12-08T10:00:00.000Z",
  "tool": "sensai-gsc@VERSION",
  "row_limit": 25000,
  "auth": "oauth",
  "total_clicks": 1234,
  "row_counts": {
    "gsc-queries.csv": 2,
    "gsc-pages.csv": 1,
    "gsc-query-page.csv": 1
  }
}
`);
  const [lookup, ...queries] = f.calls;
  assert.equal(lookup.method, "GET");
  assert.equal(lookup.url, `${API_BASE}/sites`);
  for (const c of queries) {
    const b = JSON.parse(c.body);
    assert.equal(b.type, "web");
    assert.equal(b.dataState, "final");
    assert.equal(c.method, "POST");
  }
  assert.equal(JSON.parse(queries[0].body).dimensions, undefined, "first query is the dimensionless total");
});

test("CLI: fresh and switched exports use their own provenance; check cannot relabel them", () => {
  const dir = tmp();
  const { file } = writeServiceAccountKey(tmp("gsc-key-"));
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const mock = fileURLToPath(new URL("./fixtures/gsc-cli.cjs", import.meta.url));
  const run = (...args) => execFileSync(process.execPath, ["--require", mock, cli, ...args], {
    cwd: dir, env: { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: file, GSC_PROPERTY: "" }, encoding: "utf8",
  });
  const metaPath = path.join(dir, "data", "gsc-meta.json");
  const csvPath = path.join(dir, "data", "gsc-queries.csv");

  run("export", "--property", "sc-domain:a.com", "--out", "fresh");
  const fresh = readMeta(path.join(dir, "fresh", "gsc-meta.json"));
  assert.deepEqual(Object.keys(fresh).sort(), [...exportMetaKeys, "anonymized_queries_note"].sort());
  assert.match(fresh.anonymized_queries_note, /Google omits anonymized queries/);
  assert.equal(fresh.permission_level, "siteRestrictedUser");
  assert.ok(Number.isFinite(Date.parse(fresh.checked_at)));
  assert.ok(Date.parse(fresh.checked_at) <= Date.parse(fresh.retrieved_at));

  run("check", "--property", "sc-domain:b.com");
  assert.equal(readMeta(metaPath).permission_level, "siteOwner");
  writeMeta(metaPath, { ...readMeta(metaPath), checked_at: "2000-01-01T00:00:00.000Z" });
  run("export", "--property", "sc-domain:a.com");
  const meta = readMeta(metaPath);
  assert.deepEqual(Object.keys(meta).sort(), [...exportMetaKeys, "anonymized_queries_note"].sort());
  assert.equal(meta.property, "sc-domain:a.com");
  assert.equal(meta.permission_level, "siteRestrictedUser");
  assert.ok(Date.parse(meta.checked_at) > Date.parse("2000-01-01"));
  assert.equal(meta.total_clicks, null);
  const csv = readFileSync(csvPath, "utf8");
  assert.equal(csv, "query,clicks,impressions,ctr,position\na.com,0,,,\n");

  const before = readFileSync(metaPath, "utf8");
  for (const args of [["--property", "sc-domain:b.com"], ["--property", "sc-domain:a.com"], ["--demo"]]) {
    assert.match(run("check", ...args), /unchanged to preserve existing export provenance.*--out/);
    assert.equal(readFileSync(metaPath, "utf8"), before);
    assert.equal(readFileSync(csvPath, "utf8"), csv);
  }
});

test("custom export preserves existing files and cleans up when a later page fails", async () => {
  const dir = tmp();
  writeFileSync(path.join(dir, "slice.csv"), "previous CSV");
  writeFileSync(path.join(dir, "slice.meta.json"), "previous metadata");
  const f = mockFetch((c) => {
    if (c.url.endsWith("/sites")) return json({ siteEntry: [{ siteUrl: "sc-domain:a.com", permissionLevel: "siteFullUser" }] });
    const b = JSON.parse(c.body);
    if (b.startRow === 2) return json({ error: { message: "page failed" } }, 400);
    const row = { clicks: 1, impressions: 2, ctr: 0.5, position: 1 };
    return json({ rows: b.dimensions ? [{ keys: ["1"], ...row }, { keys: ["2"], ...row }] : [row] });
  });
  await assert.rejects(runCustomExport({ gsc: client(f), property: "sc-domain:a.com", outDir: ".", cwd: dir, authId: "oauth", pageSize: 2 }, { name: "slice", dimensions: ["page"] }), /page failed/);
  const queries = f.calls.filter((c) => c.url.endsWith("/query"));
  assert.equal(JSON.parse(queries[0].body).aggregationType, "byPage", "totals retain page aggregation when grouping by page");
  assert.equal(JSON.parse(queries[1].body).aggregationType, undefined, "data request keeps auto aggregation");
  assert.deepEqual(readdirSync(dir).sort(), ["slice.csv", "slice.meta.json"]);
  assert.equal(readFileSync(path.join(dir, "slice.csv"), "utf8"), "previous CSV");
  assert.equal(readFileSync(path.join(dir, "slice.meta.json"), "utf8"), "previous metadata");
});

test("demo data: deterministic, >= 200 query rows, internally consistent, clearly fake", () => {
  const a = generateDemo();
  const b = generateDemo();
  assert.deepEqual(a, b);
  assert.ok(a.queries.length >= 200);
  assert.ok(a.pages.length >= 20);
  assert.equal(a.totalClicks, a.queries.reduce((s, r) => s + r.clicks, 0));
  assert.equal(a.totalClicks, a.pages.reduce((s, r) => s + r.clicks, 0));
  assert.equal(new Set(a.queries.map((r) => r.query)).size, a.queries.length);

  const dir = tmp();
  const s = runDemoExport("data", new Date("2026-12-08T00:00:00Z"), dir);
  const meta = readMeta(path.join(dir, "data", "gsc-meta.json"));
  assert.equal(meta.mode, "demo");
  assert.deepEqual(Object.keys(meta).sort(), [...exportMetaKeys, "demo_notice", "synthetic"].sort());
  assert.equal(meta.synthetic, true);
  assert.equal(meta.permission_level, null);
  assert.equal(meta.auth, null);
  assert.equal(meta.checked_at, null);
  assert.match(meta.demo_notice, /SYNTHETIC/);
  assert.match(meta.property, /\.example$/);
  assert.ok(s.files["gsc-queries.csv"].rows >= 200);
  assert.deepEqual(readdirSync(path.join(dir, "data")).sort(), ["gsc-meta.json", "gsc-pages.csv", "gsc-queries.csv", "gsc-query-page.csv"]);
  const first = readFileSync(path.join(dir, "data", "gsc-queries.csv"), "utf8");
  runDemoExport("data", new Date("2027-01-01T00:00:00Z"), dir);
  assert.equal(readFileSync(path.join(dir, "data", "gsc-queries.csv"), "utf8"), first, "CSV bytes identical across runs");
});

test("a real export after a demo run removes the synthetic markers", async () => {
  const dir = tmp();
  runDemoExport("data", new Date(), dir);
  await runExport({ gsc: client(exportFetch()), property: "sc-domain:a.com", days: 7, endOffset: 3, outDir: "data", cwd: dir, authId: "service_account" });
  const meta = readMeta(path.join(dir, "data", "gsc-meta.json"));
  assert.equal(meta.mode, "own");
  assert.equal(meta.synthetic, undefined);
  assert.equal(meta.demo_notice, undefined);
});

test("READ-ONLY BY CONSTRUCTION: no write verbs, no write endpoints, one scope, no secrets in src", () => {
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
  const files = [];
  const walk = (d) => readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.join(d, e.name))));
  walk(src);
  const all = files.map((f) => ({ f, t: readFileSync(f, "utf8") }));
  for (const { f, t } of all) {
    assert.doesNotMatch(t, /method:\s*["'](PUT|DELETE|PATCH)["']/, `${f} uses a write verb`);
    assert.doesNotMatch(t, /\/auth\/webmasters["'`]/, `${f} references the read-write scope`);
    assert.doesNotMatch(t, /PRIVATE KEY-----\s*\n?[A-Za-z0-9+/]{20,}/, `${f} embeds a key`);
  }
  // Search Console API calls exist only in gsc/api.ts, and only these methods are used
  const apiUsers = all.filter(({ t }) => /(?:googleapis\.com\/webmasters|searchconsole\.googleapis\.com)/.test(t)).map(({ f }) => path.basename(f));
  assert.deepEqual(apiUsers, ["api.ts"]);
  const api = all.find(({ f }) => f.endsWith("api.ts")).t;
  const requests = [...api.matchAll(/this\.request<[^>]*>\(\s*"(GET|POST)",\s*`([^`]+)`/g)].map((m) => `${m[1]} ${m[2].replace(/\$\{API_BASE\}/, "")}`).sort();
  assert.equal([...api.matchAll(/this\.request[<(]/g)].length, requests.length, "all requests must match the allowlist");
  assert.deepEqual(requests, [
    "GET /sites",
    "GET /sites/${encodeURIComponent(site)}",
    "GET /sites/${encodeURIComponent(site)}/sitemaps${suffix}",
    "GET /sites/${encodeURIComponent(site)}/sitemaps/${encodeURIComponent(feedpath)}",
    "POST /sites/${encodeURIComponent(site)}/searchAnalytics/query",
    "POST https://searchconsole.googleapis.com/v1/urlInspection/index:inspect",
  ]);
  const scopes = all.flatMap(({ t }) => [...t.matchAll(/googleapis\.com\/auth\/[a-z.]+/g)].map((m) => m[0]));
  assert.deepEqual([...new Set(scopes)], ["googleapis.com/auth/webmasters.readonly"]);
});
