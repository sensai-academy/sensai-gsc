import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../dist/mcp.js";
import { analyzeSchema } from "../dist/analyze.js";
import { tmp } from "./helpers.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const skillsDir = path.join(root, "skills");
const cli = path.join(root, "dist", "cli.js");
const skills = readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const read = (name) => readFileSync(path.join(skillsDir, name, "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
const frontmatter = (md) => Object.fromEntries((/^---\n([\s\S]*?)\n---\n/.exec(md)?.[1] ?? "").split("\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]));

async function toolSchemas() {
  const server = createServer({ cwd: tmp(), env: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "skills-test", version: "1" });
  await client.connect(b);
  const { tools } = await client.listTools();
  await client.close();
  return new Map(tools.map((t) => [t.name, t.inputSchema]));
}

test("every skill has valid Agent Skills frontmatter", () => {
  assert.ok(skills.length >= 7);
  for (const name of skills) {
    const md = read(name);
    const fm = frontmatter(md);
    assert.equal(fm.name, name, `${name}: name must match the folder`);
    assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(name.length <= 64);
    assert.ok(fm.description && fm.description.length <= 1024, `${name}: description 1-1024 chars`);
    assert.doesNotMatch(fm.description, /[<>]/);
  }
});

test("skills reference only real MCP tools and valid tool arguments", async () => {
  const schemas = await toolSchemas();
  for (const name of skills) {
    const md = read(name);
    for (const [, tool] of md.matchAll(/`((?:list|get|query|export|analyze|inspect|auth)_[a-z_]+)`/g)) {
      assert.ok(schemas.has(tool), `${name}: unknown tool ${tool}`);
    }
    for (const [, block] of md.matchAll(/```json\n([\s\S]*?)```/g)) {
      for (const line of block.trim().split("\n")) {
        const args = JSON.parse(line.replace(/"<[^>"]+>"/g, '"2026-01-01"'));
        if ("mcpServers" in args) continue;
        const fits = [...schemas].filter(([, s]) => Object.keys(args).every((k) => k in (s.properties ?? {})));
        assert.ok(fits.length, `${name}: no tool accepts ${line}`);
        if ("file" in args) assert.ok(analyzeSchema.safeParse(args).success, `${name}: invalid analyze_export args ${line}`);
      }
    }
  }
});

test("skill copy avoids out-of-scope topics and version numbers", () => {
  const files = [...skills.map((n) => path.join(skillsDir, n, "SKILL.md")), path.join(skillsDir, "README.md"), path.join(root, "docs", "skills.md")];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /backlink|digital pr|orca\.dev/i, file);
    assert.doesNotMatch(text, /\bv?\d+\.\d+\.\d+\b/, `${file}: no version numbers`);
    assert.doesNotMatch(text, /cat .*\.config|gsc-token\.json/i, file);
  }
  assert.match(readFileSync(path.join(skillsDir, "README.md"), "utf8"), /https:\/\/sensai\.io\/en\//);
});

test("Claude Code plugin manifest matches the package", () => {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const plugin = JSON.parse(readFileSync(path.join(root, ".claude-plugin", "plugin.json"), "utf8"));
  const market = JSON.parse(readFileSync(path.join(root, ".claude-plugin", "marketplace.json"), "utf8"));
  assert.equal(plugin.version, pkg.version);
  assert.equal(market.plugins[0].name, plugin.name);
  assert.equal(market.plugins[0].source, "./");
  assert.ok(pkg.files.includes("skills"));
});

test("skills install copies the bundled skills and is repeatable", () => {
  const home = tmp("gsc-skills-home-");
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const run = (...args) => execFileSync(process.execPath, [cli, "skills", ...args], { env, cwd: home, encoding: "utf8" });
  assert.match(run("list"), /gsc-traffic-check\t/);
  const out = run("install");
  for (const dir of [path.join(home, ".claude", "skills"), path.join(home, ".agents", "skills")]) {
    assert.deepEqual(readdirSync(dir).sort(), skills);
    assert.equal(readFileSync(path.join(dir, "gsc-setup", "SKILL.md"), "utf8").replace(/\r\n/g, "\n"), read("gsc-setup"));
  }
  assert.match(out, /installed gsc-setup ->/);
  mkdirSync(path.join(home, ".agents", "skills", "other-skill"));
  writeFileSync(path.join(home, ".agents", "skills", "gsc-setup", "stale.txt"), "x");
  assert.match(run("install", "--agent", "codex"), /updated gsc-setup ->/);
  assert.ok(existsSync(path.join(home, ".agents", "skills", "other-skill")), "other skills are kept");
  assert.ok(!existsSync(path.join(home, ".agents", "skills", "gsc-setup", "stale.txt")), "skill folder is replaced");

  const project = path.join(home, "proj");
  mkdirSync(project);
  execFileSync(process.execPath, [cli, "skills", "install", "--project", "--agent", "claude"], { env, cwd: project, encoding: "utf8" });
  assert.deepEqual(readdirSync(path.join(project, ".claude", "skills")).sort(), skills);
  assert.ok(!existsSync(path.join(project, ".agents")));

  const custom = path.join(home, "custom dir");
  run("install", "--dir", custom);
  assert.deepEqual(readdirSync(custom).sort(), skills);
});

test("skills install rejects bad options and symlinked skill folders", () => {
  const home = tmp("gsc-skills-bad-");
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const run = (...args) => spawnSync(process.execPath, [cli, "skills", ...args], { env, cwd: home, encoding: "utf8" });
  assert.notEqual(run("install", "--agent", "cursor").status, 0);
  assert.notEqual(run("install", "--project", "--dir", "x").status, 0);
  assert.notEqual(run("frobnicate").status, 0);
  if (process.platform !== "win32") {
    const dir = path.join(home, "target");
    mkdirSync(dir);
    symlinkSync(home, path.join(dir, "gsc-setup"));
    const r = run("install", "--dir", dir);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /symlink/);
  }
});
