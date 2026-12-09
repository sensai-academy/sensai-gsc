import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Run after npm run build. All credentials here are synthetic; no Google calls.
const project = process.cwd();
const version = JSON.parse(readFileSync(path.join(project, "package.json"), "utf8")).version;
const root = mkdtempSync(path.join(os.tmpdir(), "gsc-pack-"));
const cwd = path.join(root, "project Żółć with spaces");
const home = path.join(root, "fake profile");
const win = process.platform === "win32";
const env = { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: "", SENSAI_GSC_CONFIG_DIR: "", ...(win ? { USERPROFILE: home } : { HOME: home }) };
const opts = { cwd, env, encoding: "utf8", timeout: 120_000 };
const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], opts);
const cmdBin = ".\\node_modules\\.bin\\sensai-gsc.cmd";
const launchers = win ? [
  { shell: "cmd.exe", args: (a) => ["/d", "/c", cmdBin, ...a] },
  { shell: "powershell.exe", args: (a) => ["-NoProfile", "-NonInteractive", "-Command", `& ${cmdBin} ${a.join(" ")}; exit $LASTEXITCODE`] },
] : [{ shell: "./node_modules/.bin/sensai-gsc", args: (a) => a }];

try {
  mkdirSync(cwd);
  mkdirSync(path.join(home, ".config", "sensai"), { recursive: true });
  writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ name: "packed-gsc-smoke", private: true }));
  writeFileSync(path.join(home, ".config", "sensai", "gsc-token.json"), JSON.stringify({
    type: "authorized_user", client_id: "smoke-fake-id", refresh_token: ["smoke-fake", "refresh"].join("-"),
    scope: "https://www.googleapis.com/auth/webmasters.readonly", created_at: "2024-01-01",
  }));
  const packed = JSON.parse(npm("pack", project, "--pack-destination", root, "--json"));
  npm("install", "--ignore-scripts", "--no-audit", "--no-fund", path.join(root, packed[0].filename));

  for (const { shell, args } of launchers) {
    const run = (...argv) => execFileSync(shell, args(argv), opts);
    assert.equal(run("--version").trim(), version);
    assert.match(run("check", "--demo"), /skipped.*mode=demo|mode=demo.*skipped/i);
    assert.match(run("export", "--demo"), /DEMO \(synthetic data/);
    const data = path.join(cwd, "data");
    const files = ["gsc-meta.json", "gsc-pages.csv", "gsc-queries.csv", "gsc-query-page.csv"];
    assert.deepEqual(readdirSync(data).sort(), files);
    const meta = JSON.parse(readFileSync(path.join(data, "gsc-meta.json"), "utf8"));
    assert.equal(meta.mode, "demo");
    assert.equal(meta.synthetic, true);
    assert.match(meta.property, /\.example/);
    for (const file of files.slice(1)) {
      const csv = readFileSync(path.join(data, file), "utf8");
      assert.doesNotMatch(csv, /\r/);
      assert.match(csv, /clicks,impressions,ctr,position\n/);
      assert.equal(csv.trimEnd().split("\n").length - 1, meta.row_counts[file]);
    }

    const transport = new StdioClientTransport({ command: shell, args: args([]), cwd, env, stderr: "inherit" });
    const client = new Client({ name: "packed-gsc-smoke", version: "1" });
    try {
      await client.connect(transport, { timeout: 15_000 });
      assert.equal(client.getServerVersion()?.version, version);
      assert.match(client.getInstructions() ?? "", /Never read or print OAuth tokens/);
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((tool) => tool.name).sort(), [
        "analyze_export", "auth_status", "export_performance", "get_property", "get_sitemap", "inspect_url", "list_properties", "list_sitemaps", "query_performance",
      ]);
      const status = await client.callTool({ name: "auth_status", arguments: {} });
      assert.equal(status.isError, undefined);
      assert.equal(status.structuredContent.signedIn, true);
      assert.equal(status.structuredContent.mode, "oauth");
      assert.equal(status.structuredContent.tokenFilePresent, true);
      assert.equal(status.structuredContent.verified, false);
      assert.doesNotMatch(JSON.stringify(status), /smoke-fake/);
      const csv = path.join("data", "gsc-queries.csv");
      const analysis = await client.callTool({ name: "analyze_export", arguments: { file: csv } });
      assert.equal(analysis.isError, undefined, JSON.stringify(analysis));
      assert.deepEqual(analysis.structuredContent.columns, ["clicks", "impressions"]);
      assert.equal(analysis.structuredContent.current.rows_read, meta.row_counts["gsc-queries.csv"]);
      assert.equal(analysis.structuredContent.current.mode, "demo");
      assert.ok(analysis.structuredContent.rows[0][0] > 0);
      // Use the physical path (macOS /private/var, Windows long names even when cmd uses 8.3).
      const absolute = await client.callTool({ name: "analyze_export", arguments: { file: path.join(realpathSync.native(cwd), csv) } });
      assert.deepEqual(absolute.structuredContent, analysis.structuredContent);
      const escaped = await client.callTool({ name: "analyze_export", arguments: { file: path.resolve(cwd, "../escape.csv") } });
      assert.equal(escaped.isError, true);
    } finally {
      await client.close();
    }
    // Client config locations point into the fake profile, so the dry run never reads real client configs.
    const clientEnv = { ...env, CODEX_HOME: "", APPDATA: path.join(home, "AppData", "Roaming"), XDG_CONFIG_HOME: path.join(home, ".config") };
    const dry = execFileSync(shell, args(["install", "--dry-run", "--client", "cursor"]), { ...opts, env: clientEnv });
    assert.match(dry, /already signed in\. Skipping login/);
    assert.match(dry, /would add\s+Cursor/);
    assert.match(dry, /Run again without --dry-run/);
    assert.doesNotMatch(dry, /smoke-fake/);
    assert.ok(!existsSync(path.join(home, ".cursor")), "dry run writes nothing");
    const skillsHome = path.join(root, `skills-${launchers.findIndex((l) => l.shell === shell)}`);
    assert.match(run("skills", "list"), /gsc-traffic-check/);
    assert.match(run("skills", "install", "--dir", skillsHome), /installed gsc-setup/);
    assert.match(readFileSync(path.join(skillsHome, "gsc-traffic-check", "SKILL.md"), "utf8"), /^---\r?\nname: gsc-traffic-check\r?\n/);
    console.log(`Packed CLI and MCP passed via ${shell}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
