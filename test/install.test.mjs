import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyClient, appDataDir, cliArgs, codexHome, describeClients, findExecutable, hasTomlServer, mergeJson, mergeToml,
  parseClientName, parseSelection, removeJson, removeToml, serverCommand, spawnPlan,
} from "../dist/install.js";
import { tmp } from "./helpers.mjs";

// Every test uses a temporary HOME and fake configs; nothing reads the real ~/.config/sensai or real client configs.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "dist", "cli.js");
const SECRET = ["other", "server", "secret"].join("-");
const realPlatform = process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux";

function fakeCtx({ platform = realPlatform, home = tmp("gsc-install-home-"), env = {}, bins = {}, runs = [], respond = () => ({ status: 0, stdout: "", stderr: "" }) } = {}) {
  return {
    platform, home, env, runs,
    which: (cmd) => bins[cmd],
    run: (file, args) => { runs.push([file, ...args]); return respond(file, args); },
    now: () => new Date("2026-12-09T12:00:00Z"),
  };
}
const byId = (ctx) => Object.fromEntries(describeClients(ctx).map((c) => [c.id, c]));
const backups = (dir) => readdirSync(dir).filter((f) => f.includes(".sensai-gsc-backup-"));

test("server command uses npx, or cmd /c npx on native Windows", () => {
  assert.deepEqual(serverCommand("darwin"), { command: "npx", args: ["-y", "@sensaiio/gsc"] });
  assert.deepEqual(serverCommand("linux"), { command: "npx", args: ["-y", "@sensaiio/gsc"] });
  assert.deepEqual(serverCommand("win32"), { command: "cmd", args: ["/c", "npx", "-y", "@sensaiio/gsc"] });
});

test("client CLI arguments: Claude Code user scope, Windows stdio transport and cmd /c; Codex add and remove", () => {
  assert.deepEqual(cliArgs("claude-code", "add", "darwin"), ["mcp", "add", "--scope", "user", "gsc", "--", "npx", "-y", "@sensaiio/gsc"]);
  assert.deepEqual(cliArgs("claude-code", "add", "linux"), ["mcp", "add", "--scope", "user", "gsc", "--", "npx", "-y", "@sensaiio/gsc"]);
  assert.deepEqual(cliArgs("claude-code", "add", "win32"), ["mcp", "add", "--transport", "stdio", "--scope", "user", "gsc", "--", "cmd", "/c", "npx", "-y", "@sensaiio/gsc"]);
  assert.deepEqual(cliArgs("claude-code", "remove", "win32"), ["mcp", "remove", "--scope", "user", "gsc"]);
  assert.deepEqual(cliArgs("codex", "add", "linux"), ["mcp", "add", "gsc", "--", "npx", "-y", "@sensaiio/gsc"]);
  assert.deepEqual(cliArgs("codex", "add", "win32"), ["mcp", "add", "gsc", "--", "cmd", "/c", "npx", "-y", "@sensaiio/gsc"]);
  assert.deepEqual(cliArgs("codex", "remove", "darwin"), ["mcp", "remove", "gsc"]);
});

test("config paths for macOS", () => {
  const c = byId(fakeCtx({ platform: "darwin", home: "/Users/ana" }));
  assert.equal(c["claude-desktop"].file, "/Users/ana/Library/Application Support/Claude/claude_desktop_config.json");
  assert.equal(c.vscode.file, "/Users/ana/Library/Application Support/Code/User/mcp.json");
  assert.equal(c.cursor.file, "/Users/ana/.cursor/mcp.json");
  assert.equal(c.windsurf.file, "/Users/ana/.codeium/windsurf/mcp_config.json");
  assert.equal(c.codex.file, "/Users/ana/.codex/config.toml");
  assert.deepEqual(c.cursor.json.entry, { command: "npx", args: ["-y", "@sensaiio/gsc"] });
  assert.deepEqual(c.vscode.json, { ...c.vscode.json, key: "servers", entry: { type: "stdio", command: "npx", args: ["-y", "@sensaiio/gsc"] } });
});

test("config paths for Windows use APPDATA (any case), USERPROFILE files and the cmd wrapper", () => {
  const c = byId(fakeCtx({ platform: "win32", home: "C:\\Users\\Ana", env: { appdata: "D:\\Roaming" } }));
  assert.equal(c["claude-desktop"].file, "D:\\Roaming\\Claude\\claude_desktop_config.json");
  assert.equal(c.vscode.file, "D:\\Roaming\\Code\\User\\mcp.json");
  assert.equal(c.cursor.file, "C:\\Users\\Ana\\.cursor\\mcp.json");
  assert.equal(c.windsurf.file, "C:\\Users\\Ana\\.codeium\\windsurf\\mcp_config.json");
  assert.equal(c.codex.file, "C:\\Users\\Ana\\.codex\\config.toml");
  assert.deepEqual(c["claude-desktop"].json.entry, { command: "cmd", args: ["/c", "npx", "-y", "@sensaiio/gsc"] });
  assert.equal(appDataDir("win32", "C:\\Users\\Ana", {}), "C:\\Users\\Ana\\AppData\\Roaming");
  assert.equal(appDataDir("win32", "C:\\Users\\Ana", { APPDATA: "relative" }), "C:\\Users\\Ana\\AppData\\Roaming");
});

test("config paths for Linux follow XDG_CONFIG_HOME; CODEX_HOME moves the Codex config", () => {
  const c = byId(fakeCtx({ platform: "linux", home: "/home/ana" }));
  assert.equal(c["claude-desktop"].file, "/home/ana/.config/Claude/claude_desktop_config.json");
  assert.equal(c.vscode.file, "/home/ana/.config/Code/User/mcp.json");
  assert.equal(appDataDir("linux", "/home/ana", { XDG_CONFIG_HOME: "/xdg" }), "/xdg");
  assert.equal(appDataDir("linux", "/home/ana", { XDG_CONFIG_HOME: "rel" }), "/home/ana/.config");
  assert.equal(codexHome("linux", "/home/ana", { CODEX_HOME: "/opt/codex" }), "/opt/codex");
  assert.equal(codexHome("win32", "C:\\Users\\Ana", { codex_home: "E:\\codex" }), "E:\\codex");
});

test("detection: CLIs on PATH, config folders for the others", () => {
  const home = tmp("gsc-detect-");
  let c = byId(fakeCtx({ home }));
  assert.ok(Object.values(c).every((x) => !x.detected));
  mkdirSync(path.join(home, ".cursor"));
  mkdirSync(path.join(home, ".codex"));
  mkdirSync(path.join(home, ".codeium", "windsurf"), { recursive: true });
  c = byId(fakeCtx({ home, bins: { claude: "/bin/claude" } }));
  assert.equal(c["claude-code"].detected, true);
  assert.equal(c["claude-code"].cli, "/bin/claude");
  assert.equal(c.codex.detected, true);
  assert.equal(c.codex.cli, undefined);
  assert.equal(c.cursor.detected, true);
  assert.equal(c.windsurf.detected, true);
  assert.equal(c.vscode.detected, false);
});

test("findExecutable honours PATHEXT and Path casing on Windows and skips relative PATH entries", () => {
  const seen = [];
  const exists = (set) => (f) => { seen.push(f); return set.has(f); };
  assert.equal(findExecutable("claude", "win32", { Path: "C:\\a;\"C:\\b\"", PATHEXT: ".EXE;.CMD" }, exists(new Set(["C:\\b\\claude.cmd"]))), "C:\\b\\claude.cmd");
  assert.equal(findExecutable("claude", "linux", { PATH: "bin:/usr/bin" }, exists(new Set(["bin/claude", "/usr/bin/claude"]))), "/usr/bin/claude");
  assert.ok(!seen.includes("bin/claude"));
  assert.equal(findExecutable("codex", "darwin", {}, () => true), undefined);
});

test("Windows batch shims run through cmd.exe /d /c with an argument array", () => {
  assert.deepEqual(spawnPlan("C:\\npm\\claude.cmd", ["mcp", "add"], "win32", { ComSpec: "C:\\Windows\\system32\\cmd.exe" }), ["C:\\Windows\\system32\\cmd.exe", ["/d", "/c", "C:\\npm\\claude.cmd", "mcp", "add"]]);
  assert.deepEqual(spawnPlan("C:\\bin\\claude.exe", ["mcp"], "win32", {}), ["C:\\bin\\claude.exe", ["mcp"]]);
  assert.deepEqual(spawnPlan("/usr/bin/claude", ["mcp"], "linux", {}), ["/usr/bin/claude", ["mcp"]]);
});

test("client names and interactive answers", () => {
  assert.equal(parseClientName("claude"), "claude-code");
  assert.equal(parseClientName("VSCode"), "vscode");
  assert.throws(() => parseClientName("emacs"), /unknown --client/);
  assert.deepEqual(parseSelection("", 3), [0, 1, 2]);
  assert.deepEqual(parseSelection("Y", 2), [0, 1]);
  assert.deepEqual(parseSelection("n", 2), []);
  assert.deepEqual(parseSelection("3, 1 1", 3), [0, 2]);
  assert.equal(parseSelection("4", 3), undefined);
  assert.equal(parseSelection("x", 3), undefined);
});

test("JSON merge keeps other servers, style, BOM and CRLF; it is idempotent and never replaces gsc", () => {
  const entry = { command: "npx", args: ["-y", "@sensaiio/gsc"] };
  const created = mergeJson(undefined, "mcpServers", entry);
  assert.deepEqual(JSON.parse(created.text), { mcpServers: { gsc: entry } });
  assert.equal(mergeJson("  \n", "servers", entry).status, "added");

  const text = "\uFEFF{\r\n\t\"theme\": 1,\r\n\t\"mcpServers\": {\"other\": {\"env\": {\"TOKEN\": \"" + SECRET + "\"}}}\r\n}\r\n";
  const r = mergeJson(text, "mcpServers", entry);
  assert.equal(r.status, "added");
  assert.ok(r.text.startsWith("\uFEFF{\r\n\t\"theme\""));
  assert.doesNotMatch(r.text.replace(/\r\n/g, ""), /\n/);
  const parsed = JSON.parse(r.text.slice(1));
  assert.equal(parsed.mcpServers.other.env.TOKEN, SECRET);
  assert.deepEqual(parsed.mcpServers.gsc, entry);
  assert.equal(mergeJson(r.text, "mcpServers", entry).status, "exists");
  assert.equal(mergeJson('{"mcpServers":{"gsc":{"command":"custom"}}}', "mcpServers", entry).status, "exists");
});

test("malformed JSON is refused without quoting the file", () => {
  for (const bad of ['{"mcpServers": {"x": "' + SECRET + '",}', "// comment\n{}", "[1]", "null", '{"mcpServers": []}', '{"servers": "x"}']) {
    const key = bad.includes("servers\"") && !bad.includes("mcp") ? "servers" : "mcpServers";
    const r = mergeJson(bad, key, {});
    assert.equal(r.status, "invalid", bad);
    assert.doesNotMatch(r.reason, new RegExp(SECRET));
    assert.equal(removeJson(bad, key).status === "removed", false);
  }
});

test("JSON removal deletes only gsc", () => {
  const r = removeJson('{"servers":{"gsc":{"type":"stdio"},"keep":{"command":"x"}},"inputs":[]}', "servers");
  assert.deepEqual(JSON.parse(r.text), { servers: { keep: { command: "x" } }, inputs: [] });
  assert.equal(removeJson(r.text, "servers").status, "absent");
  assert.equal(removeJson(undefined, "servers").status, "absent");
});

test("Codex TOML: append once, detect existing tables, refuse unsupported layouts, remove sub-tables", () => {
  const base = `model = "o5"\n\n[mcp_servers.other]\ncommand = "x"\nenv = { TOKEN = "${SECRET}" }\n`;
  const added = mergeToml(base, "linux");
  assert.equal(added.status, "added");
  assert.ok(added.text.startsWith(base));
  assert.match(added.text, /\n\n\[mcp_servers\.gsc\]\ncommand = "npx"\nargs = \["-y", "@sensaiio\/gsc"\]\n$/);
  assert.equal(mergeToml(added.text, "linux").status, "exists");
  assert.match(mergeToml(undefined, "win32").text, /^\[mcp_servers\.gsc\]\ncommand = "cmd"\nargs = \["\/c", "npx", "-y", "@sensaiio\/gsc"\]\n$/);
  assert.match(mergeToml("a = 1", "linux").text, /^a = 1\n\n\[mcp_servers\.gsc\]/);
  assert.match(mergeToml("a = 1\r\n", "linux").text, /^a = 1\r\n\r\n\[mcp_servers\.gsc\]\r\ncommand/);
  assert.ok(hasTomlServer('[mcp_servers."gsc"]\n'));
  assert.ok(hasTomlServer("[mcp_servers.gsc.tools.export_performance]\napproval_mode = \"approve\"\n"));
  assert.ok(!hasTomlServer("[mcp_servers.gsc2]\n"));
  assert.equal(mergeToml("[mcp_servers]\nother = {}\n", "linux").status, "invalid");
  assert.equal(mergeToml("mcp_servers.other.command = \"x\"\n", "linux").status, "invalid");
  assert.equal(mergeToml("a\0b", "linux").status, "invalid");

  const withTools = added.text + `\n[mcp_servers.gsc.tools.export_performance]\napproval_mode = "approve"\n\n[profiles.fast]\nmodel = "x"\n`;
  const removed = removeToml(withTools);
  assert.equal(removed.status, "removed");
  assert.equal(removed.text, base + `\n[profiles.fast]\nmodel = "x"\n`);
  assert.equal(removeToml(removed.text).status, "absent");
  assert.equal(removeToml(mergeToml(undefined, "linux").text).text, "");
});

test("JSON clients: backup, merge, idempotency, dry-run, removal", () => {
  const ctx = fakeCtx();
  const cursorDir = path.join(ctx.home, ".cursor");
  mkdirSync(cursorDir);
  const file = path.join(cursorDir, "mcp.json");
  const original = JSON.stringify({ mcpServers: { other: { env: { TOKEN: SECRET } } } }, null, 2) + "\n";
  writeFileSync(file, original);
  const cursor = byId(ctx).cursor;

  const dry = applyClient(ctx, cursor, "add", true);
  assert.equal(dry.outcome, "would-add");
  assert.equal(readFileSync(file, "utf8"), original);
  assert.deepEqual(backups(cursorDir), []);

  const r = applyClient(ctx, cursor, "add", false);
  assert.equal(r.outcome, "added");
  assert.equal(readFileSync(r.backup, "utf8"), original);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).mcpServers.gsc, serverCommand(realPlatform));
  assert.equal(JSON.parse(readFileSync(file, "utf8")).mcpServers.other.env.TOKEN, SECRET);
  assert.ok(!JSON.stringify(r).includes(SECRET));

  assert.equal(applyClient(ctx, cursor, "add", false).outcome, "exists");
  assert.equal(backups(cursorDir).length, 1, "no backup when nothing changes");

  assert.equal(applyClient(ctx, cursor, "remove", true).outcome, "would-remove");
  const removed = applyClient(ctx, cursor, "remove", false);
  assert.equal(removed.outcome, "removed");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), JSON.parse(original));
  assert.equal(applyClient(ctx, cursor, "remove", false).outcome, "absent");
  assert.equal(backups(cursorDir).length, 2);
});

test("JSON clients: a missing file is created; malformed files are left untouched", () => {
  const ctx = fakeCtx();
  const c = byId(ctx);
  const created = applyClient(ctx, c.windsurf, "add", false);
  assert.equal(created.outcome, "added");
  assert.equal(created.backup, undefined);
  assert.deepEqual(JSON.parse(readFileSync(c.windsurf.file, "utf8")), { mcpServers: { gsc: serverCommand(realPlatform) } });

  mkdirSync(path.dirname(c.vscode.file), { recursive: true });
  const bad = `{\n  // my servers\n  "servers": {"x": {"env": {"T": "${SECRET}"}}}\n}\n`;
  writeFileSync(c.vscode.file, bad);
  const r = applyClient(ctx, c.vscode, "add", false);
  assert.equal(r.outcome, "failed");
  assert.match(r.detail, /not plain JSON/);
  assert.doesNotMatch(JSON.stringify(r), new RegExp(SECRET));
  assert.equal(readFileSync(c.vscode.file, "utf8"), bad);
  assert.deepEqual(backups(path.dirname(c.vscode.file)), []);
  assert.equal(applyClient(ctx, c.vscode, "remove", false).outcome, "failed");

  mkdirSync(c["claude-desktop"].file, { recursive: true });
  assert.equal(applyClient(ctx, c["claude-desktop"], "add", false).outcome, "failed");
});

test("JSON clients write through a symlinked config", { skip: process.platform === "win32" }, () => {
  const ctx = fakeCtx();
  const real = path.join(ctx.home, "dotfiles", "mcp.json");
  mkdirSync(path.dirname(real));
  writeFileSync(real, "{}\n");
  mkdirSync(path.join(ctx.home, ".cursor"));
  symlinkSync(real, path.join(ctx.home, ".cursor", "mcp.json"));
  assert.equal(applyClient(ctx, byId(ctx).cursor, "add", false).outcome, "added");
  assert.ok(JSON.parse(readFileSync(real, "utf8")).mcpServers.gsc);
});

test("Claude Code goes through its CLI: Windows cmd /c, existing entries, failures, dry-run", () => {
  for (const platform of ["darwin", "linux", "win32"]) {
    const runs = [];
    const ctx = fakeCtx({ platform, bins: { claude: "/x/claude" }, runs });
    const r = applyClient(ctx, byId(ctx)["claude-code"], "add", false);
    assert.equal(r.outcome, "added");
    assert.deepEqual(runs, [["/x/claude", ...cliArgs("claude-code", "add", platform)]]);
    if (platform === "win32") assert.ok(runs[0].join(" ").includes("--transport stdio --scope user gsc -- cmd /c npx -y @sensaiio/gsc"));
  }
  const runs = [];
  let ctx = fakeCtx({ bins: { claude: "/x/claude" }, runs });
  assert.equal(applyClient(ctx, byId(ctx)["claude-code"], "add", true).outcome, "would-add");
  assert.deepEqual(runs, [], "dry-run runs nothing");

  ctx = fakeCtx({ bins: { claude: "/x/claude" }, respond: () => ({ status: 1, stdout: "", stderr: "MCP server gsc already exists in user config\n" }) });
  assert.equal(applyClient(ctx, byId(ctx)["claude-code"], "add", false).outcome, "exists");
  ctx = fakeCtx({ bins: { claude: "/x/claude" }, respond: () => ({ status: 1, stdout: "", stderr: "No MCP server named \"gsc\" in user scope" }) });
  assert.equal(applyClient(ctx, byId(ctx)["claude-code"], "remove", false).outcome, "absent");
  ctx = fakeCtx({ bins: { claude: "/x/claude" }, respond: () => ({ status: null, stdout: "", stderr: "", error: "spawn EACCES" }) });
  const failed = applyClient(ctx, byId(ctx)["claude-code"], "add", false);
  assert.equal(failed.outcome, "failed");
  assert.match(failed.detail, /EACCES/);
  ctx = fakeCtx();
  assert.equal(applyClient(ctx, byId(ctx)["claude-code"], "add", false).outcome, "skipped");
});

test("Codex: CLI when available (with a backup first), TOML edit otherwise, existing table left alone", () => {
  const runs = [];
  let ctx = fakeCtx({ platform: "win32", bins: { codex: "C:\\npm\\codex.cmd" }, runs });
  // Use a real folder for the config even with a mocked Windows platform.
  const codexDir = path.join(ctx.home, ".codex");
  mkdirSync(codexDir);
  const file = path.join(codexDir, "config.toml");
  writeFileSync(file, `model = "x"\n`);
  const spec = { ...byId(ctx).codex, file };
  const r = applyClient(ctx, spec, "add", false);
  assert.equal(r.outcome, "added");
  assert.deepEqual(runs, [["C:\\npm\\codex.cmd", "mcp", "add", "gsc", "--", "cmd", "/c", "npx", "-y", "@sensaiio/gsc"]]);
  assert.equal(readFileSync(r.backup, "utf8"), `model = "x"\n`);

  writeFileSync(file, `[mcp_servers.gsc]\ncommand = "custom"\n`);
  assert.equal(applyClient(ctx, spec, "add", false).outcome, "exists");
  assert.equal(runs.length, 1);

  ctx = fakeCtx();
  mkdirSync(path.join(ctx.home, ".codex"));
  const codex = byId(ctx).codex;
  assert.equal(applyClient(ctx, codex, "add", true).outcome, "would-add");
  assert.ok(!existsSync(codex.file));
  assert.equal(applyClient(ctx, codex, "add", false).outcome, "added");
  assert.ok(hasTomlServer(readFileSync(codex.file, "utf8")));
  assert.equal(applyClient(ctx, codex, "add", false).outcome, "exists");
  assert.equal(applyClient(ctx, codex, "remove", false).outcome, "removed");
  assert.equal(readFileSync(codex.file, "utf8"), "");
});

// ---------- CLI end to end, isolated HOME and an empty PATH ----------

function isolatedEnv(home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|home|userprofile|appdata|localappdata|xdg_config_home|codex_home|sensai_gsc_config_dir|google_application_credentials|gsc_property)$/i.test(k)));
  const bin = path.join(home, "empty-bin");
  mkdirSync(bin, { recursive: true });
  return { ...env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"), XDG_CONFIG_HOME: path.join(home, ".config"), PATH: bin };
}
const runCli = (home, ...args) => spawnSync(process.execPath, [cli, ...args], { env: isolatedEnv(home), cwd: home, encoding: "utf8", input: "" });

test("install --yes adds gsc to detected clients and prints the summary", () => {
  const home = tmp("gsc-install-cli-");
  mkdirSync(path.join(home, ".cursor"));
  const r = runCli(home, "install", "--yes", "--no-login");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /not signed in\. Skipping login \(--no-login\)/);
  assert.match(r.stdout, /found\s+Cursor/);
  assert.match(r.stdout, /not found\s+Claude Code/);
  assert.match(r.stdout, /added\s+Cursor/);
  assert.match(r.stdout, /First prompts to try/);
  assert.match(r.stdout, /skills install/);
  assert.ok(!existsSync(path.join(home, ".agents")), "skills are not installed automatically");
  assert.ok(JSON.parse(readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8")).mcpServers.gsc);
  assert.match(runCli(home, "install", "--yes", "--no-login").stdout, /already set\s+Cursor/);

  const un = runCli(home, "uninstall", "--yes");
  assert.equal(un.status, 0);
  assert.match(un.stdout, /removed\s+Cursor/);
  assert.match(un.stdout, /auth logout/);
  assert.deepEqual(JSON.parse(readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8")), { mcpServers: {} });
  assert.match(runCli(home, "install", "--remove", "--yes").stdout, /not present\s+Cursor/);
});

test("install --dry-run changes nothing and does not sign in", () => {
  const home = tmp("gsc-install-dry-");
  mkdirSync(path.join(home, ".cursor"));
  const r = runCli(home, "install", "--dry-run", "--no-browser");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Would run: npx @sensaiio\/gsc auth login --no-browser/);
  assert.match(r.stdout, /would add\s+Cursor/);
  assert.deepEqual(readdirSync(path.join(home, ".cursor")), []);
  assert.ok(!existsSync(path.join(home, ".config", "sensai")));
  const explicit = runCli(home, "install", "--dry-run", "--client", "vscode", "--client", "windsurf");
  assert.match(explicit.stdout, /would add\s+VS Code/);
  assert.match(explicit.stdout, /would add\s+Windsurf/);
  assert.doesNotMatch(explicit.stdout, /would add\s+Cursor/);
});

test("install skips login when already signed in and never prints the token", () => {
  const home = tmp("gsc-install-signed-");
  mkdirSync(path.join(home, ".config", "sensai"), { recursive: true });
  const refresh = ["fake", "refresh", "not-a-secret"].join("-");
  writeFileSync(path.join(home, ".config", "sensai", "gsc-token.json"), JSON.stringify({ type: "authorized_user", client_id: "cid", refresh_token: refresh, scope: "https://www.googleapis.com/auth/webmasters.readonly", created_at: "2026-01-01" }));
  const r = runCli(home, "install", "--yes");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /already signed in\. Skipping login/);
  assert.match(r.stdout, /No supported MCP client was found/);
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(refresh));
});

test("install without a terminal needs --yes, --client or --dry-run; bad flags fail before any change", () => {
  const home = tmp("gsc-install-notty-");
  mkdirSync(path.join(home, ".cursor"));
  const r = runCli(home, "install", "--no-login");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--yes/);
  assert.deepEqual(readdirSync(path.join(home, ".cursor")), []);
  assert.notEqual(runCli(home, "install", "--client", "emacs").status, 0);
  assert.notEqual(runCli(home, "install", "--frobnicate").status, 0);
  assert.notEqual(runCli(home, "uninstall", "--yes", "--no-browser").status, 0);
});

test("a failing client makes install exit 1 but the others are still configured", () => {
  const home = tmp("gsc-install-fail-");
  mkdirSync(path.join(home, ".cursor"));
  writeFileSync(path.join(home, ".cursor", "mcp.json"), "{ not json");
  mkdirSync(path.join(home, ".codeium", "windsurf"), { recursive: true });
  const r = runCli(home, "install", "--yes", "--no-login");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAILED\s+Cursor/);
  assert.match(r.stdout, /added\s+Windsurf/);
  assert.equal(readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"), "{ not json");
});

test("help lists install and uninstall", () => {
  const out = execFileSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
  assert.match(out, /sensai-gsc install \[--yes\]/);
  assert.match(out, /sensai-gsc uninstall/);
});
