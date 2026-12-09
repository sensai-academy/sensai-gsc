/**
 * `sensai-gsc install` / `uninstall`: add or remove the "gsc" MCP server entry in the MCP clients found on this machine.
 *
 * Uses each client's own CLI when it has one (Claude Code, Codex); otherwise edits the client's JSON or TOML config:
 * back up first, merge instead of overwrite, keep the file valid, never touch an existing "gsc" entry, never print
 * file contents (configs can hold other servers' secrets). Nothing here contacts the network.
 */
import { spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { UserError } from "./errors.js";

export type Platform = "darwin" | "win32" | "linux";
type Env = Record<string, string | undefined>;

export const SERVER_NAME = "gsc";
export const PACKAGE = "@sensaiio/gsc";

export const CLIENT_IDS = ["claude-code", "codex", "claude-desktop", "cursor", "vscode", "windsurf"] as const;
export type ClientId = typeof CLIENT_IDS[number];
const ALIASES: Record<string, ClientId> = { claude: "claude-code", "claude-code": "claude-code", codex: "codex", "claude-desktop": "claude-desktop", desktop: "claude-desktop", cursor: "cursor", vscode: "vscode", code: "vscode", "vs-code": "vscode", windsurf: "windsurf" };

export function parseClientName(name: string): ClientId {
  const id = ALIASES[name.trim().toLowerCase()];
  if (!id) throw new UserError(`unknown --client ${name}`, `use one of: ${CLIENT_IDS.join(", ")}`);
  return id;
}

export interface RunResult { status: number | null; stdout: string; stderr: string; error?: string }

export interface InstallContext {
  platform: Platform;
  home: string;
  env: Env;
  /** Full path of an executable on PATH, or undefined. */
  which(cmd: string): string | undefined;
  /** Runs a resolved executable with an argument array (no shell string). */
  run(file: string, args: string[]): RunResult;
  /** Timestamp for backup names. */
  now(): Date;
}

/** The command an MCP client should launch. Native Windows needs `cmd /c` because npx is a batch shim. */
export function serverCommand(platform: Platform): { command: string; args: string[] } {
  return platform === "win32"
    ? { command: "cmd", args: ["/c", "npx", "-y", PACKAGE] }
    : { command: "npx", args: ["-y", PACKAGE] };
}

function pathApi(platform: Platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

function envGet(env: Env, key: string, platform: Platform): string | undefined {
  if (platform !== "win32") return env[key];
  const k = Object.keys(env).find((name) => name.toLowerCase() === key.toLowerCase());
  return k === undefined ? undefined : env[k];
}

/** Roaming app data on Windows, ~/Library/Application Support on macOS, $XDG_CONFIG_HOME or ~/.config on Linux. */
export function appDataDir(platform: Platform, home: string, env: Env): string {
  const p = pathApi(platform);
  if (platform === "darwin") return p.join(home, "Library", "Application Support");
  if (platform === "win32") {
    const appData = envGet(env, "APPDATA", platform);
    return appData && p.isAbsolute(appData) ? appData : p.join(home, "AppData", "Roaming");
  }
  const xdg = env.XDG_CONFIG_HOME;
  return xdg && p.isAbsolute(xdg) ? xdg : p.join(home, ".config");
}

export function codexHome(platform: Platform, home: string, env: Env): string {
  const p = pathApi(platform);
  const custom = envGet(env, "CODEX_HOME", platform);
  return custom && p.isAbsolute(custom) ? custom : p.join(home, ".codex");
}

interface JsonTarget { kind: "json"; file: string; detectDir: string; key: "mcpServers" | "servers"; entry: Record<string, unknown> }

export interface ClientSpec {
  id: ClientId;
  label: string;
  /** Detected on this machine. */
  detected: boolean;
  /** CLI path, when the client is configured through its CLI. */
  cli?: string;
  /** Config file to edit when there is no CLI (Codex: also used to detect an existing entry). */
  file?: string;
  json?: JsonTarget;
  verify: string;
}

export function describeClients(ctx: InstallContext): ClientSpec[] {
  const { platform, home, env } = ctx;
  const p = pathApi(platform);
  const appData = appDataDir(platform, home, env);
  const cmd = serverCommand(platform);
  const isDir = (dir: string) => { try { return statSync(dir).isDirectory(); } catch { return false; } };
  const json = (file: string, detectDir: string, key: JsonTarget["key"], entry: Record<string, unknown>): JsonTarget => ({ kind: "json", file, detectDir, key, entry });
  const mcpEntry = { command: cmd.command, args: cmd.args };

  const claudeCli = ctx.which("claude");
  const codexCli = ctx.which("codex");
  const codexDir = codexHome(platform, home, env);
  const desktop = json(p.join(appData, "Claude", "claude_desktop_config.json"), p.join(appData, "Claude"), "mcpServers", mcpEntry);
  const cursor = json(p.join(home, ".cursor", "mcp.json"), p.join(home, ".cursor"), "mcpServers", mcpEntry);
  const vscode = json(p.join(appData, "Code", "User", "mcp.json"), p.join(appData, "Code", "User"), "servers", { type: "stdio", ...mcpEntry });
  const windsurf = json(p.join(home, ".codeium", "windsurf", "mcp_config.json"), p.join(home, ".codeium", "windsurf"), "mcpServers", mcpEntry);

  return [
    { id: "claude-code", label: "Claude Code", detected: !!claudeCli, ...(claudeCli ? { cli: claudeCli } : {}), verify: "start a new Claude Code session and run /mcp (or `claude mcp get gsc`)" },
    { id: "codex", label: "Codex", detected: !!codexCli || isDir(codexDir), ...(codexCli ? { cli: codexCli } : {}), file: p.join(codexDir, "config.toml"), verify: "start a new Codex session; `codex mcp list` shows gsc" },
    { id: "claude-desktop", label: "Claude Desktop", detected: isDir(desktop.detectDir), file: desktop.file, json: desktop, verify: "fully quit Claude Desktop and open it again; gsc appears under Settings > Developer" },
    { id: "cursor", label: "Cursor", detected: isDir(cursor.detectDir), file: cursor.file, json: cursor, verify: "restart Cursor; gsc appears under Settings > MCP" },
    { id: "vscode", label: "VS Code", detected: isDir(vscode.detectDir), file: vscode.file, json: vscode, verify: "reload the VS Code window; run MCP: List Servers and start gsc" },
    { id: "windsurf", label: "Windsurf", detected: isDir(windsurf.detectDir), file: windsurf.file, json: windsurf, verify: "restart Windsurf or refresh the MCP servers in Cascade" },
  ];
}

// ---------- JSON configs ----------

export type MergeResult =
  | { status: "added" | "removed"; text: string }
  | { status: "exists" | "absent" }
  | { status: "invalid"; reason: string };

function detectStyle(text: string) {
  const bom = text.startsWith("﻿");
  const body = bom ? text.slice(1) : text;
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const indent = /\n([ \t]+)"/.exec(body)?.[1] ?? "  ";
  return { bom, body, eol, indent };
}

function render(value: unknown, style: { bom: boolean; eol: string; indent: string }): string {
  const out = JSON.stringify(value, null, style.indent) + "\n";
  return (style.bom ? "﻿" : "") + (style.eol === "\n" ? out : out.replace(/\n/g, style.eol));
}

function parseObject(text: string | undefined): { ok: true; value: Record<string, unknown>; style: ReturnType<typeof detectStyle> } | { ok: false; reason: string } {
  const style = detectStyle(text ?? "");
  if (!style.body.trim()) return { ok: true, value: {}, style };
  let value: unknown;
  // Never include the parser message: newer Node versions quote file content, which may hold other servers' secrets.
  try { value = JSON.parse(style.body); } catch { return { ok: false, reason: "the file is not plain JSON (comments or a syntax error?)" }; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, reason: "the file does not contain a JSON object" };
  return { ok: true, value: value as Record<string, unknown>, style };
}

/** Adds servers[name] = entry. Leaves any existing entry with that name untouched. */
export function mergeJson(text: string | undefined, key: string, entry: Record<string, unknown>, name = SERVER_NAME): MergeResult {
  const parsed = parseObject(text);
  if (!parsed.ok) return { status: "invalid", reason: parsed.reason };
  const root = parsed.value;
  const servers = root[key];
  if (servers !== undefined && (!servers || typeof servers !== "object" || Array.isArray(servers))) {
    return { status: "invalid", reason: `"${key}" is not a JSON object` };
  }
  if (servers && Object.prototype.hasOwnProperty.call(servers, name)) return { status: "exists" };
  root[key] = { ...(servers as Record<string, unknown> | undefined), [name]: entry };
  return { status: "added", text: render(root, parsed.style) };
}

/** Removes servers[name]; every other key is kept as is. */
export function removeJson(text: string | undefined, key: string, name = SERVER_NAME): MergeResult {
  if (text === undefined) return { status: "absent" };
  const parsed = parseObject(text);
  if (!parsed.ok) return { status: "invalid", reason: parsed.reason };
  const servers = parsed.value[key];
  if (!servers || typeof servers !== "object" || Array.isArray(servers) || !Object.prototype.hasOwnProperty.call(servers, name)) return { status: "absent" };
  delete (servers as Record<string, unknown>)[name];
  return { status: "removed", text: render(parsed.value, parsed.style) };
}

// ---------- Codex TOML ----------

const TOML_GSC_HEADER = /^\s*\[\s*mcp_servers\s*\.\s*(?:gsc|"gsc"|'gsc')\s*(?:\]|\.)/;
const TOML_ANY_HEADER = /^\s*\[/;
// Layouts we do not edit by hand: a bare [mcp_servers] table, or mcp_servers as a dotted key or inline table.
const TOML_UNSUPPORTED = /^\s*(?:\[\s*mcp_servers\s*\]|mcp_servers\s*[.=])/;

export function tomlBlock(platform: Platform, eol = "\n"): string {
  const { command, args } = serverCommand(platform);
  return [`[mcp_servers.${SERVER_NAME}]`, `command = ${JSON.stringify(command)}`, `args = [${args.map((a) => JSON.stringify(a)).join(", ")}]`].join(eol) + eol;
}

export function hasTomlServer(text: string | undefined): boolean {
  return !!text && text.split(/\r?\n/).some((line) => TOML_GSC_HEADER.test(line));
}

export function mergeToml(text: string | undefined, platform: Platform): MergeResult {
  const body = text ?? "";
  if (body.includes("\0")) return { status: "invalid", reason: "the file is not a text file" };
  const lines = body.split(/\r?\n/);
  if (lines.some((l) => TOML_GSC_HEADER.test(l))) return { status: "exists" };
  if (lines.some((l) => TOML_UNSUPPORTED.test(l))) return { status: "invalid", reason: "mcp_servers is written as a table or dotted keys this tool does not edit; add gsc by hand" };
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const sep = !body ? "" : body.endsWith("\n") ? eol : eol + eol;
  return { status: "added", text: body + sep + tomlBlock(platform, eol) };
}

/** Drops [mcp_servers.gsc] and its sub-tables (for example tool approvals); other tables are kept byte for byte. */
export function removeToml(text: string | undefined): MergeResult {
  if (text === undefined || !hasTomlServer(text)) return { status: "absent" };
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const out: string[] = [];
  let skipping = false;
  for (const line of text.split(/\r?\n/)) {
    if (TOML_ANY_HEADER.test(line)) skipping = TOML_GSC_HEADER.test(line);
    if (!skipping) out.push(line);
  }
  let joined = out.join(eol).replace(new RegExp(`(?:${eol}){3,}`, "g"), eol + eol);
  if (!joined.trim()) joined = "";
  return { status: "removed", text: joined };
}

// ---------- files ----------

function readText(file: string): string | undefined {
  try { return readFileSync(file, "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

/** Copies the file next to itself before a change; keeps its permissions. Returns the backup path. */
export function backupFile(file: string, now: Date): string {
  let backup = `${file}.sensai-gsc-backup-${stamp(now)}`;
  for (let i = 2; existsSync(backup); i++) backup = `${file}.sensai-gsc-backup-${stamp(now)}-${i}`;
  copyFileSync(file, backup);
  if (process.platform !== "win32") chmodSync(backup, statSync(file).mode & 0o777);
  return backup;
}

/** Atomic replace (temp file + rename) that writes through a symlink and keeps the file's permissions. */
export function writeConfig(file: string, text: string): void {
  const target = existsSync(file) ? realpathSync(file) : file;
  const dir = path.dirname(target);
  mkdirSync(dir, { recursive: true });
  const mode = existsSync(target) ? statSync(target).mode & 0o777 : 0o600;
  const tmp = path.join(dir, `.${path.basename(target)}.${randomBytes(6).toString("hex")}.tmp`);
  writeFileSync(tmp, text, { mode });
  if (process.platform !== "win32") chmodSync(tmp, mode);
  renameSync(tmp, target);
}

function assertRegularFile(file: string): void {
  try {
    const target = lstatSync(file).isSymbolicLink() ? realpathSync(file) : file;
    if (!statSync(target).isFile()) throw new UserError(`not a regular file: ${file}`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

// ---------- running client CLIs ----------

export function findExecutable(cmd: string, platform: Platform, env: Env, isExecutable = defaultIsExecutable): string | undefined {
  const p = pathApi(platform);
  const dirs = (envGet(env, "PATH", platform) ?? "").split(platform === "win32" ? ";" : ":").filter(Boolean);
  const exts = platform === "win32" ? (envGet(env, "PATHEXT", platform) ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const dir of dirs) {
    const clean = dir.replace(/^"(.*)"$/, "$1");
    if (!p.isAbsolute(clean)) continue; // a relative PATH entry would depend on the current folder
    for (const ext of exts) {
      const candidate = p.join(clean, cmd + ext.toLowerCase());
      if (isExecutable(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

function defaultIsExecutable(file: string, platform: Platform): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch { return false; }
}

/** The process to spawn for a resolved CLI. Windows batch shims (npm installs) need cmd.exe; no shell string is built. */
export function spawnPlan(file: string, args: string[], platform: Platform, env: Env): [string, string[]] {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(file)) {
    const comspec = envGet(env, "ComSpec", platform);
    const shell = comspec && path.win32.isAbsolute(comspec) ? comspec : "cmd.exe";
    return [shell, ["/d", "/c", file, ...args]];
  }
  return [file, args];
}

export function defaultContext(env: Env = process.env): InstallContext {
  const platform = (["darwin", "win32"].includes(process.platform) ? process.platform : "linux") as Platform;
  return {
    platform,
    home: os.homedir(),
    env,
    which: (cmd) => findExecutable(cmd, platform, env),
    run: (file, args) => {
      const [cmd, argv] = spawnPlan(file, args, platform, env);
      const r = spawnSync(cmd, argv, { encoding: "utf8", timeout: 120_000, env: env as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", ...(r.error ? { error: r.error.message } : {}) };
    },
    now: () => new Date(),
  };
}

/** CLI arguments that add or remove the server. */
export function cliArgs(id: "claude-code" | "codex", action: "add" | "remove", platform: Platform): string[] {
  const { command, args } = serverCommand(platform);
  if (id === "claude-code") {
    if (action === "remove") return ["mcp", "remove", "--scope", "user", SERVER_NAME];
    return ["mcp", "add", ...(platform === "win32" ? ["--transport", "stdio"] : []), "--scope", "user", SERVER_NAME, "--", command, ...args];
  }
  return action === "remove" ? ["mcp", "remove", SERVER_NAME] : ["mcp", "add", SERVER_NAME, "--", command, ...args];
}

function displayCommand(file: string, args: string[]): string {
  const name = path.basename(file).replace(/\.(cmd|bat|exe)$/i, "");
  return [name, ...args].join(" ");
}

function firstLine(text: string): string {
  return (text.split(/\r?\n/).find((l) => l.trim()) ?? "").trim().slice(0, 200);
}

// ---------- applying ----------

export type Outcome = "added" | "exists" | "removed" | "absent" | "would-add" | "would-remove" | "skipped" | "failed";
export interface ClientResult { id: ClientId; label: string; outcome: Outcome; where: string; detail?: string; backup?: string; verify: string }

export function applyClient(ctx: InstallContext, client: ClientSpec, action: "add" | "remove", dryRun: boolean): ClientResult {
  const base = { id: client.id, label: client.label, verify: client.verify };
  try {
    // Claude Code: its CLI owns ~/.claude.json, which this tool never reads or edits.
    if (client.id === "claude-code") {
      if (!client.cli) return { ...base, outcome: "skipped", where: "claude CLI", detail: "the `claude` command is not on PATH; install Claude Code or use the command in the README" };
      const args = cliArgs("claude-code", action, ctx.platform);
      const shown = displayCommand(client.cli, args);
      if (dryRun) return { ...base, outcome: action === "add" ? "would-add" : "would-remove", where: "user scope (claude CLI)", detail: `would run: ${shown}` };
      const r = ctx.run(client.cli, args);
      const err = r.error ?? firstLine(r.stderr || r.stdout);
      if (r.status === 0) return { ...base, outcome: action === "add" ? "added" : "removed", where: "user scope (claude CLI)", detail: `ran: ${shown}` };
      if (action === "add" && /already exists/i.test(err)) return { ...base, outcome: "exists", where: "claude CLI", detail: "a gsc server is already configured; left as is" };
      if (action === "remove" && /not found|no .*server|does not exist/i.test(err)) return { ...base, outcome: "absent", where: "user scope (claude CLI)" };
      return { ...base, outcome: "failed", where: "claude CLI", detail: `\`${shown}\` failed${err ? `: ${err}` : ""}` };
    }

    if (client.id === "codex") {
      const file = client.file!;
      assertRegularFile(file);
      const text = readText(file);
      if (action === "add" && hasTomlServer(text)) return { ...base, outcome: "exists", where: file, detail: "[mcp_servers.gsc] already exists; left as is" };
      if (action === "remove" && !hasTomlServer(text)) return { ...base, outcome: "absent", where: file };
      if (client.cli) {
        const args = cliArgs("codex", action, ctx.platform);
        const shown = displayCommand(client.cli, args);
        if (dryRun) return { ...base, outcome: action === "add" ? "would-add" : "would-remove", where: file, detail: `would back up the config, then run: ${shown}` };
        const backup = text !== undefined ? backupFile(file, ctx.now()) : undefined;
        const r = ctx.run(client.cli, args);
        if (r.status === 0) return { ...base, outcome: action === "add" ? "added" : "removed", where: file, detail: `ran: ${shown}`, ...(backup ? { backup } : {}) };
        const err = r.error ?? firstLine(r.stderr || r.stdout);
        return { ...base, outcome: "failed", where: file, detail: `\`${shown}\` failed${err ? `: ${err}` : ""}`, ...(backup ? { backup } : {}) };
      }
      return applyText(ctx, base, file, text, action === "add" ? mergeToml(text, ctx.platform) : removeToml(text), dryRun);
    }

    const target = client.json!;
    assertRegularFile(target.file);
    const text = readText(target.file);
    return applyText(ctx, base, target.file, text, action === "add" ? mergeJson(text, target.key, target.entry) : removeJson(text, target.key), dryRun);
  } catch (e) {
    const message = e instanceof UserError ? e.message : (e as NodeJS.ErrnoException).code ?? "unexpected error";
    return { ...base, outcome: "failed", where: client.file ?? client.label, detail: message };
  }
}

function applyText(ctx: InstallContext, base: { id: ClientId; label: string; verify: string }, file: string, before: string | undefined, change: MergeResult, dryRun: boolean): ClientResult {
  if (change.status === "invalid") return { ...base, outcome: "failed", where: file, detail: `${change.reason}; the file was not changed` };
  if (change.status === "exists") return { ...base, outcome: "exists", where: file, detail: "a gsc entry already exists; left as is" };
  if (change.status === "absent") return { ...base, outcome: "absent", where: file };
  if (change.status !== "added" && change.status !== "removed") throw new Error("unreachable");
  const added = change.status === "added";
  if (dryRun) {
    return { ...base, outcome: added ? "would-add" : "would-remove", where: file, detail: before === undefined ? "would create the file" : "would back up the file, then update it" };
  }
  const backup = before !== undefined ? backupFile(file, ctx.now()) : undefined;
  writeConfig(file, change.text);
  return { ...base, outcome: added ? "added" : "removed", where: file, ...(backup ? { backup } : {}), ...(before === undefined ? { detail: "created the file" } : {}) };
}

/** Text shown before asking: the exact entry that will be added. */
export function entryPreview(platform: Platform): string {
  const { command, args } = serverCommand(platform);
  return `${command} ${args.join(" ")}`;
}

/** Parses "", "y", "n", "all", "none" or a list like "1,3" against a list of n items. Undefined means invalid. */
export function parseSelection(answer: string, n: number): number[] | undefined {
  const a = answer.trim().toLowerCase();
  if (a === "" || a === "y" || a === "yes" || a === "all") return [...Array(n).keys()];
  if (a === "n" || a === "no" || a === "none") return [];
  const picks = a.split(/[\s,]+/).filter(Boolean).map(Number);
  if (!picks.length || picks.some((x) => !Number.isInteger(x) || x < 1 || x > n)) return undefined;
  return [...new Set(picks.map((x) => x - 1))].sort((x, y) => x - y);
}

