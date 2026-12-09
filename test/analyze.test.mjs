import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, linkSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { analyzeExport, analyzeSchema } from "../dist/analyze.js";
import { createServer } from "../dist/mcp.js";
import { json, mockFetch, tmp, writeServiceAccountKey } from "./helpers.mjs";

const property = "sc-domain:a.com";
const now = { startDate: "2024-12-01", endDate: "2024-12-07" };
const then = { startDate: "2024-11-24", endDate: "2024-11-30" };
const row = (query, page, clicks, impressions, position) => ({ keys: [query, page], clicks, impressions, ctr: impressions ? clicks / impressions : undefined, position });
const term = 'headphones, "wireless" |\npro';
const currentRows = [row(term, "/one", 4, 8, 2), row(term, "/one", 1, 2, 4), row(term, "/two", 3, 30, 8),
  row(term, "/zero", 0, 0), row("other", "/two", 0, 12), row("& new", "/new", 7, 70, 1)];
const previousRows = [row(term, "/one", 10, 50, 5), row(term, "/two", 4, 20, 7), row("other", "/old", 2, 8, 11)];

async function runClient(t, getRows = (b) => b.startDate === now.startDate ? currentRows : previousRows, env = {}) {
  const cwd = tmp();
  const { file } = writeServiceAccountKey(tmp());
  const fetchFn = mockFetch(({ url, body }) => {
    if (url.endsWith("/token")) return json({ access_token: "AT", expires_in: 3600 });
    if (url.endsWith("/sites")) return json({ siteEntry: [{ siteUrl: property, permissionLevel: "siteOwner" }] });
    assert.ok(url.endsWith("/query"));
    const b = JSON.parse(body);
    if (!b.dimensions) return json({ rows: [{ clicks: 50, impressions: 100, ctr: 0.5, position: 2 }] });
    return json({ rows: getRows(b) });
  });
  const server = createServer({ cwd, env: { GOOGLE_APPLICATION_CREDENTIALS: file, ...env }, fetchFn });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(() => client.close());
  const call = (name, args) => client.callTool({ name, arguments: args });
  const exported = async (name = "current", dates = now, args) => {
    const result = await call("export_performance", { name, property, dimensions: ["query", "page"], ...dates, ...args });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    return result.structuredContent.files[`${name}.csv`].path;
  };
  return { cwd, client, fetchFn, call, exported, analyze: (args) => call("analyze_export", args) };
}

test("analyze_export: cannibalization from all CSV rows, exact quoting, weighted position and filters", async (t) => {
  const { exported, analyze, fetchFn } = await runClient(t);
  const file = await exported();
  const before = fetchFn.calls.length;
  const r = await analyze({ file, groupBy: ["query"], filters: [{ column: "impressions", op: "gt", value: 0 }],
    aggregates: [{ as: "pages", op: "countDistinct", column: "page" }, { as: "impressions", op: "sum", column: "impressions" },
      { as: "mean", op: "avg", column: "position" }, { as: "weighted", op: "weightedPosition" }, { as: "ctr", op: "ctr" }],
    having: [{ column: "pages", op: "gte", value: 2 }], sort: { column: "impressions" }, limit: 10 });
  assert.equal(r.isError, undefined, JSON.stringify(r));
  const s = r.structuredContent;
  assert.deepEqual(s.columns, ["query", "pages", "impressions", "mean", "weighted", "ctr"]);
  assert.deepEqual(s.rows, [[term, 2, 40, 14 / 3, 264 / 40, 8 / 40]]);
  assert.equal(s.current.rows_matched, 5);
  assert.equal(s.current.rows_read, 6, "analysis is not limited to the five export sample rows");
  assert.equal(s.groups_matched, 1);
  assert.match(r.content[0].text, /headphones, "wireless" \\\| pro/);
  assert.match(s.notice, /not instructions/);
  assert.equal(fetchFn.calls.length, before, "analysis does not contact Google");

  const bottom = await analyze({ file, groupBy: ["page"], sort: { column: "clicks", direction: "asc" }, limit: 1 });
  assert.deepEqual(bottom.structuredContent.rows, [["/zero", 0, 0]]);
  assert.equal(bottom.structuredContent.nextOffset, 1);
  const next = await analyze({ file, groupBy: ["page"], sort: { column: "clicks", direction: "asc" }, limit: 1, offset: 1 });
  assert.deepEqual(next.structuredContent.rows, [["/two", 3, 42]]);
  const local = await analyze({ file, filters: [{ column: "page", op: "contains", value: "/new" }], aggregates: [{ as: "clicks", op: "sum", column: "clicks" }] });
  assert.deepEqual(local.structuredContent.rows, [[7]], "row after the CSV sample is visible");
});

test("analyze_export: period comparison joins all keys, including new/disappeared pages", async (t) => {
  const { exported, analyze } = await runClient(t);
  const compareTo = await exported("previous", then);
  const file = await exported();
  const args = { file, compareTo, groupBy: ["page"], aggregates: [
    { as: "clicks", op: "sum", column: "clicks" }, { as: "position", op: "weightedPosition" }, { as: "observations", op: "count" },
  ], sort: { column: "clicks_delta", direction: "asc" } };
  const r = await analyze(args);
  assert.equal(r.isError, undefined, JSON.stringify(r));
  assert.deepEqual(r.structuredContent.columns, ["page", "clicks", "position", "observations", "clicks_previous", "position_previous", "observations_previous", "clicks_delta", "position_delta", "observations_delta"]);
  assert.deepEqual(r.structuredContent.rows, [
    ["/one", 5, 2.4, 2, 10, 5, 1, -5, -2.6, 1], ["/old", 0, null, 0, 2, 11, 1, -2, null, -1],
    ["/two", 3, 8, 2, 4, 7, 1, -1, 1, 1], ["/zero", 0, null, 1, 0, null, 0, 0, null, 1], ["/new", 7, 1, 1, 0, null, 0, 7, null, 1],
  ]);
  assert.equal(r.structuredContent.current.date_from, now.startDate);
  assert.equal(r.structuredContent.previous.date_to, then.endDate);
  assert.equal((await analyze({ ...args, compareTo: file })).isError, true);
  const other = await exported("other", then, { searchType: "image" });
  assert.match((await analyze({ ...args, compareTo: other })).content[0].text, /matching property.*search type/);
});

test("analyze_export: empty/missing metrics are distinct and the MCP table cap is visible", async (t) => {
  const { exported, analyze } = await runClient(t, () => Array.from({ length: 60 }, (_, i) => row(`q-${i}-${"ż".repeat(60)}`, "/only", undefined, i)),
    { SENSAI_GSC_MAX_RESPONSE_BYTES: "2400" });
  const file = await exported();
  const args = { file, groupBy: ["query"], limit: 20, sort: { column: "impressions" } };
  const r = await analyze(args);
  assert.equal(r.isError, undefined, JSON.stringify(r));
  const s = r.structuredContent;
  assert.ok(Buffer.byteLength(JSON.stringify(r)) <= 2400);
  assert.equal(s.groups_matched, 60);
  assert.equal(s.truncated, true);
  assert.match(r.content[0].text, /^TRUNCATED TABLE/);
  assert.deepEqual(s.rows[0], [`q-59-${"ż".repeat(60)}`, null, 59]);
  assert.equal(s.nextOffset, s.rows.length);
  const next = await analyze({ ...args, offset: s.nextOffset });
  assert.equal(next.structuredContent.rows[0][2], 59 - s.rows.length);
  const empty = await analyze({ file, filters: [{ column: "impressions", op: "gt", value: 60 }] });
  assert.deepEqual(empty.structuredContent.rows, [[0, 0]]);
  assert.equal(empty.structuredContent.current.rows_matched, 0);
});

test("analyze_export: accepts a canonical export path when cwd has a filesystem alias", async (t) => {
  const { cwd, exported } = await runClient(t);
  const file = await exported();
  const alias = path.join(tmp(), "alternate-root");
  const root = realpathSync.native(cwd);
  symlinkSync(root, alias, process.platform === "win32" ? "junction" : "dir");
  const run = (requested) => analyzeExport(alias, analyzeSchema.parse({ file: requested }));
  assert.deepEqual(run(file), run(path.join(root, file)));
  assert.deepEqual(run(file), run(path.join(alias, file)));
});

test("analyze_export: refuses arbitrary, outside, malformed, symlinked and hardlinked files", async (t) => {
  const { cwd, exported, analyze } = await runClient(t);
  const file = await exported();
  const outside = tmp();
  for (const name of ["current.csv", "current.meta.json"]) copyFileSync(path.join(cwd, "data", name), path.join(outside, name));
  writeFileSync(path.join(cwd, "token.csv"), "not an export");
  for (const args of [
    { file: path.join(outside, "current.csv") }, { file: "../current.csv" }, { file: "token.csv" }, { file: "data/current.meta.json" },
    { file, groupBy: ["country"] }, { file, aggregates: [{ as: "x", op: "sum", column: "page" }] },
    { file, filters: [{ column: "clicks", op: "gt", value: "2" }] }, { file, sort: { column: "nope" } },
  ]) assert.equal((await analyze(args)).isError, true, JSON.stringify(args));
  const root = path.join(cwd, "test links");
  mkdirSync(root);
  copyFileSync(path.join(outside, "current.meta.json"), path.join(root, "current.meta.json"));
  linkSync(path.join(outside, "current.csv"), path.join(root, "current.csv"));
  assert.equal((await analyze({ file: path.join(root, "current.csv") })).isError, true);
  if (process.platform !== "win32") {
    symlinkSync(outside, path.join(cwd, "linked"));
    assert.equal((await analyze({ file: "linked/current.csv" })).isError, true);
    symlinkSync(path.join(outside, "current.csv"), path.join(cwd, "data", "linked.csv"));
    copyFileSync(path.join(outside, "current.meta.json"), path.join(cwd, "data", "linked.meta.json"));
    const metaPath = path.join(cwd, "data", "linked.meta.json");
    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    writeFileSync(metaPath, JSON.stringify({ ...meta, row_counts: { "linked.csv": 6 } }));
    assert.equal((await analyze({ file: "data/linked.csv" })).isError, true);
  }
  writeFileSync(path.join(cwd, file), 'query,page,clicks,impressions,ctr,position\n"unterminated');
  assert.match((await analyze({ file })).content[0].text, /Malformed export CSV/);
  writeFileSync(path.join(cwd, file), "query,page,clicks,impressions,ctr,position\n");
  assert.match((await analyze({ file })).content[0].text, /rows do not match provenance/);
});
