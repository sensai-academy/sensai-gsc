import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { tmp, writeServiceAccountKey } from "./helpers.mjs";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const run = (cwd, argv, { flags = [], env = {} } = {}) => spawnSync(process.execPath, [...flags, cli, "export", ...argv], {
  cwd, encoding: "utf8", env: { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: "", ...env },
});

test("CLI: custom flags and repeatable filters send the exact requested slice", () => {
  const cwd = tmp();
  const { file } = writeServiceAccountKey(tmp());
  const mock = path.join(cwd, "mock-fetch.cjs");
  writeFileSync(mock, `
    const assert = require("node:assert/strict");
    const reply = (body) => new Response(JSON.stringify(body));
    global.fetch = async (url, init) => {
      if (url === "https://oauth2.googleapis.com/token") return reply({ access_token: "mock", expires_in: 3600 });
      if (url === "https://www.googleapis.com/webmasters/v3/sites") return reply({ siteEntry: [{ siteUrl: "sc-domain:example.com", permissionLevel: "siteRestrictedUser" }] });
      assert.equal(url, "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query");
      const body = JSON.parse(init.body);
      assert.deepEqual(body.dimensionFilterGroups, [{ groupType: "and", filters: [
        { dimension: "country", operator: "equals", expression: "pol" },
        { dimension: "query", operator: "contains", expression: "red boots" },
      ], filterLists: [{ dimension: "device", expressions: ["MOBILE", "TABLET"] }] }]);
      assert.equal(body.aggregationType, "byProperty");
      assert.equal(body.type, "image");
      assert.equal(body.dataState, "all");
      assert.equal(body.startDate, "2024-12-01");
      assert.equal(body.endDate, "2024-12-02");
      const row = { clicks: 20, impressions: 100, ctr: 0.2, position: 4 };
      if (!body.dimensions) return reply({ rows: [row] });
      assert.deepEqual(body.dimensions, ["query", "country"]);
      return reply({ rows: [{ ...row, keys: ["red boots", "pol"] }] });
    };
  `);
  const result = run(cwd, [
    "--property", "sc-domain:example.com", "--dimensions", "query,country", "--name", "my-slice",
    "--filter", "country equals pol", "--filter", "query contains red boots", "--filter-list", "device MOBILE,TABLET", "--search-type", "image",
    "--aggregation-type", "byProperty", "--data-state", "all", "--start-date", "2024-12-01", "--end-date", "2024-12-02",
  ], { flags: ["--require", mock], env: { GOOGLE_APPLICATION_CREDENTIALS: file } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /my-slice\.csv/);
  assert.deepEqual(readdirSync(path.join(cwd, "data")).sort(), ["my-slice.csv", "my-slice.meta.json"]);
  assert.equal(readFileSync(path.join(cwd, "data/my-slice.csv"), "utf8"), "query,country,clicks,impressions,ctr,position\nred boots,pol,20,100,0.2,4\n");
});

test("CLI: bad filters, dates, names and paths fail before auth; demo stays compatible", () => {
  const cwd = tmp();
  for (const [argv, error] of [
    [["--filter", "country pol"], /--filter must be/],
    [["--start-date", "2024-12-01"], /startDate and endDate must be provided together/],
    [["--start-date", "2024-12-01", "--end-date", "9999-12-31"], /must not be in the future \(Pacific Time\)/],
    [["--name", "../escape"], /name:/],
    [["--name", "slice", "--out", path.resolve(cwd, "abs")], /out must be a relative folder/],
    [["--demo", "--name", "slice"], /--demo cannot be combined/],
  ]) {
    const result = run(cwd, argv);
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
  }
  assert.deepEqual(readdirSync(cwd), []);
  const demo = run(cwd, ["--demo", "--days", "90", "--end-offset", "3", "--out", "data"]);
  assert.equal(demo.status, 0, demo.stderr);
  assert.match(demo.stdout, /DEMO \(synthetic data, fictional site\)/);
  assert.deepEqual(readdirSync(path.join(cwd, "data")).sort(), ["gsc-meta.json", "gsc-pages.csv", "gsc-queries.csv", "gsc-query-page.csv"]);
});
