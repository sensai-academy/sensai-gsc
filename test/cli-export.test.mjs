import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { tmp, writeServiceAccountKey } from "./helpers.mjs";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const runCli = (cwd, argv, { flags = [], env = {}, input } = {}) => spawnSync(process.execPath, [...flags, cli, ...argv], {
  cwd, encoding: "utf8", timeout: 15_000, input,
  env: { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: "", GSC_PROPERTY: "", ...env },
});
const run = (cwd, argv, opts) => runCli(cwd, ["export", ...argv], opts);

for (const headless of [false, true]) {
  test(`CLI: ${headless ? "headless" : "browser"} login exchanges one token, writes no data and lists next steps`, () => {
    const cwd = tmp(), config = tmp();
    const mock = fileURLToPath(new URL("./fixtures/mock-cli-login.cjs", import.meta.url));
    const result = runCli(cwd, ["auth", "login", ...(headless ? ["--no-browser"] : [])], {
      flags: ["--require", mock], input: headless ? "mock-code\n" : undefined,
      env: { SENSAI_GSC_CONFIG_DIR: config, SENSAI_GSC_CLIENT_ID: "mock-client", SENSAI_GSC_CLIENT_SECRET: "mock-client-secret" },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readdirSync(config), ["gsc-token.json"]);
    assert.equal(JSON.parse(readFileSync(path.join(config, "gsc-token.json"), "utf8")).refresh_token, "mock-refresh");
    assert.deepEqual(readdirSync(cwd), [], "login leaves the working directory untouched");
    assert.match(result.stdout, /Signed in with Google.*\n.*\n\s*Next steps \(optional\):/);
    assert.match(result.stdout, /npx @sensaiio\/gsc check \[--property P\]/);
    assert.match(result.stdout, /npx @sensaiio\/gsc export \[--property P\] \[--days 90\] \[--end-offset 3\] \[--out data\] \[--demo\]/);
    assert.match(result.stdout, /90 days ending 3 days ago.*final.*data\/gsc-\*\.csv.*data\/gsc-meta\.json/);
    for (const tool of ["list_properties", "get_property", "query_performance", "export_performance", "inspect_url",
      "list_sitemaps", "get_sitemap", "analyze_export", "auth_status"]) assert.ok(result.stdout.includes(tool), tool);
    assert.doesNotMatch(result.stdout, /mock-access|mock-refresh/);
  });
}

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

test("CLI: JSON commands cover every documented read endpoint and pass unused fields through", () => {
  const cwd = tmp();
  const { file } = writeServiceAccountKey(tmp());
  const mock = path.join(cwd, "mock-fetch.cjs");
  writeFileSync(mock, `
    const assert = require("node:assert/strict");
    const reply = (body) => new Response(JSON.stringify(body));
    global.fetch = async (target, init) => {
      const url = new URL(target);
      if (url.hostname === "oauth2.googleapis.com") return reply({ access_token: "mock", expires_in: 3600 });
      const site = "sc-domain:example.com";
      if (url.pathname === "/v1/urlInspection/index:inspect") {
        assert.equal(init.method, "POST");
        assert.deepEqual(JSON.parse(init.body), { inspectionUrl: "https://example.com/", siteUrl: site, languageCode: "pl-PL" });
        return reply({ inspectionResult: { richResultsResult: { verdict: "PASS" }, mobileUsabilityResult: { verdict: "NEUTRAL" } } });
      }
      const base = "/webmasters/v3/sites";
      const exact = base + "/" + encodeURIComponent(site);
      const permissionLevel = "siteFullUser";
      if (url.pathname === base) return reply({ siteEntry: [{ siteUrl: site, permissionLevel }, { siteUrl: "https://example.net/", permissionLevel: "siteUnverifiedUser" }] });
      if (url.pathname === exact) return reply({ siteUrl: site, permissionLevel });
      const sitemap = { contents: [{ indexed: "42", submitted: "45", type: "web" }], isSitemapsIndex: true };
      if (url.pathname === exact + "/sitemaps") {
        assert.equal(url.searchParams.get("sitemapIndex"), "https://example.com/index.xml?x=1&y=2");
        return reply({ sitemap: [sitemap] });
      }
      if (url.pathname === exact + "/sitemaps/" + encodeURIComponent("https://example.com/index.xml")) return reply(sitemap);
      assert.equal(url.pathname, exact + "/searchAnalytics/query");
      assert.equal(init.method, "POST");
      const request = JSON.parse(init.body);
      assert.deepEqual(request.dimensions, ["date"]);
      assert.deepEqual(request.dimensionFilterGroups, [{ groupType: "and", filterLists: [{ dimension: "country", expressions: ["pol", "fra"] }] }]);
      assert.equal(request.rowLimit, request.startRow === 1 ? 2 : 1);
      const rows = request.startRow === 1 ? [{ keys: ["2024-12-01"], clicks: 4, ctr: 0.2 }, { keys: ["2024-12-02"], clicks: 6 }] : [{ keys: ["2024-12-03"], clicks: 8 }];
      return reply({ rows, responseAggregationType: "byProperty", metadata: { first_incomplete_date: "2024-12-02" } });
    };
  `);
  const json = (...args) => {
    const result = runCli(cwd, args, { flags: ["--require", mock], env: { GOOGLE_APPLICATION_CREDENTIALS: file } });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const property = "sc-domain:example.com", withProperty = ["--property", property];
  assert.deepEqual(json("properties", ...withProperty), { siteUrl: property, permissionLevel: "siteFullUser" });
  assert.equal(json("properties").properties.length, 1);
  assert.equal(json("properties", "--include-unverified").properties.length, 2);
  assert.equal(json("sitemaps", ...withProperty, "--sitemap-index", "https://example.com/index.xml?x=1&y=2").sitemaps[0].isSitemapsIndex, true);
  assert.equal(json("sitemaps", ...withProperty, "--feedpath", "https://example.com/index.xml").contents[0].indexed, "42");
  assert.equal(json("inspect-url", "https://example.com/", ...withProperty, "--language-code", "pl-PL").inspectionResult.richResultsResult.verdict, "PASS");
  const query = json("query", ...withProperty, "--dimensions", "date", "--data-state", "all", "--row-limit", "2", "--start-row", "1",
    "--dimension-filter-groups", '[{"filterLists":[{"dimension":"country","expressions":["pol","fra"]}]}]');
  assert.equal(query.rows[0].ctr, 0.2);
  assert.equal(Object.hasOwn(query.rows[1], "ctr"), false);
  assert.equal(query.metadata.first_incomplete_date, "2024-12-02");
  assert.equal(query.responseAggregationType, "byProperty");
  assert.equal(query.nextStartRow, 3);
  assert.deepEqual(readdirSync(cwd), ["mock-fetch.cjs"], "read commands write no data files");
});

test("CLI: platform check remembers the exact ID and --scope opts in to a named AI export", () => {
  const cwd = tmp(), config = tmp();
  const site = { siteUrl: "sc-creator-profile:instagram.com/example", permissionLevel: "siteRestrictedUser",
    platformProperty: { platform: "instagram", handle: "example" } };
  writeFileSync(path.join(config, "gsc-token.json"), JSON.stringify({ type: "authorized_user", client_id: "mock", refresh_token: "mock" }));
  const mock = path.join(cwd, "mock-fetch.cjs");
  writeFileSync(mock, `
    const assert = require("node:assert/strict");
    const site = ${JSON.stringify(site)};
    const base = "/webmasters/v3/sites";
    const exact = base + "/" + encodeURIComponent(site.siteUrl);
    const reply = (b) => new Response(JSON.stringify(b));
    global.fetch = async (target, init) => {
      const url = new URL(target);
      if (url.hostname === "oauth2.googleapis.com") return reply({ access_token: "mock", expires_in: 3600 });
      if (url.pathname === base) return reply({ siteEntry: [site, { siteUrl: "sc-domain:other.example", permissionLevel: "siteOwner" }] });
      if (url.pathname === exact) return reply(site);
      assert.equal(url.pathname, exact + "/searchAnalytics/query");
      const b = JSON.parse(init.body);
      if (b.scope === undefined) {
        return reply({ rows: [{ keys: b.dimensions?.map(() => "test"), clicks: 4, impressions: 12, ctr: 1/3, position: 2 }] });
      }
      assert.equal(b.scope, "generativeAi");
      assert.equal(b.type, "web");
      assert.equal(b.startDate, "2026-05-18");
      assert.equal(b.endDate, "2026-05-22");
      const row = { clicks: 2, impressions: 8, ctr: 0.25 };
      if (!b.dimensions?.length) return reply({ rows: [row] });
      assert.deepEqual(b.dimensions, ["device"]);
      return reply({ rows: [{ keys: ["MOBILE"], ...row }] });
    };
  `);
  const opts = { flags: ["--require", mock], env: { SENSAI_GSC_CONFIG_DIR: config } };
  const cli = (...args) => runCli(cwd, args, opts);
  const platformArgs = ["--property", site.siteUrl];
  const listed = cli("properties", ...platformArgs);
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout), site);
  const checked = cli("check", ...platformArgs);
  assert.equal(checked.status, 0, checked.stderr || checked.stdout);
  assert.match(checked.stdout, /sc-creator-profile:instagram\.com\/example.*instagram example/);
  assert.deepEqual(JSON.parse(readFileSync(path.join(cwd, "data/gsc-meta.json"), "utf8")).platformProperty, site.platformProperty);

  const ai = ["--scope", "generativeAi", "--start-date", "2026-05-01", "--end-date", "2026-05-22"];
  const query = cli("query", ...platformArgs, ...ai);
  assert.equal(query.status, 0, query.stderr);
  assert.match(query.stderr, /moved to 2026-05-18/);
  const data = JSON.parse(query.stdout);
  assert.deepEqual(data.dimensions, []);
  assert.deepEqual(data.rows, [{ clicks: 2, impressions: 8, ctr: 0.25 }]);
  assert.equal(data.scope, "generativeAi");
  const exported = cli("export", ...ai, "--dimensions", "device", "--name", "ai-device");
  assert.equal(exported.status, 0, exported.stderr);
  assert.match(exported.stderr, /moved to 2026-05-18/);
  assert.equal(readFileSync(path.join(cwd, "data/ai-device.csv"), "utf8"), "device,clicks,impressions,ctr,position\nMOBILE,2,8,0.25,\n");
  const meta = JSON.parse(readFileSync(path.join(cwd, "data/ai-device.meta.json"), "utf8"));
  assert.equal(meta.property, site.siteUrl);
  assert.equal(meta.scope, "generativeAi");
  assert.equal(meta.totals.position, null);
  const legacy = cli("export");
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(path.join(cwd, "data/gsc-meta.json"), "utf8")), "scope"), false);
  assert.equal(readFileSync(path.join(cwd, "data/gsc-queries.csv"), "utf8"), "query,clicks,impressions,ctr,position\ntest,4,12,0.3333333333333333,2\n");
  const inspect = cli("inspect-url", "https://instagram.com/example", ...platformArgs);
  assert.equal(inspect.status, 1);
  assert.match(inspect.stderr, /URL Inspection is not applicable to platform properties/);
});

test("CLI: bad filters, dates, names and paths fail before auth; demo stays compatible", () => {
  const cwd = tmp();
  for (const [argv, error] of [
    [["--filter", "country pol"], /--filter must be/],
    [["--start-date", "2024-12-01"], /startDate and endDate must be provided together/],
    [["--start-date", "2024-12-01", "--end-date", "9999-12-31"], /must not be in the future \(Pacific Time\)/],
    [["--name", "../escape"], /name:/],
    [["--name", "slice", "--out", path.resolve(cwd, "../escape")], /inside the working directory/],
    [["--demo", "--name", "slice"], /--demo cannot be combined/],
    [["--scope", "generativeAi", "--search-type", "image"], /requires web, webMultimodal or discover/],
    [["--scope", "generativeAi", "--dimensions", "query"], /does not support grouping by query/],
    [["--scope", "generativeAi", "--filter", "query contains word"], /does not support query filters/],
    [["--scope", "generativeAi", "--start-date", "2026-05-01", "--end-date", "2026-05-17"], /data starts on 2026-05-18/],
  ]) {
    const result = run(cwd, argv);
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
  }
  const ranked = runCli(cwd, ["query", "--scope", "generativeAi", "--order-by", "position:asc"]);
  assert.equal(ranked.status, 1);
  assert.match(ranked.stderr, /has no position metric/);
  assert.deepEqual(readdirSync(cwd), []);
  const demo = run(cwd, ["--demo", "--days", "90", "--end-offset", "3", "--out", "data"]);
  assert.equal(demo.status, 0, demo.stderr);
  assert.match(demo.stdout, /DEMO \(synthetic data, fictional site\)/);
  assert.deepEqual(readdirSync(path.join(cwd, "data")).sort(), ["gsc-meta.json", "gsc-pages.csv", "gsc-queries.csv", "gsc-query-page.csv"]);
});
