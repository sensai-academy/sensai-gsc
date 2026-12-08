import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { loadDotEnv, DOTENV_ALLOWLIST } from "../dist/dotenv.js";
import { configDir, tokenPath } from "../dist/paths.js";
import { writeFileAtomic } from "../dist/csv.js";
import { withFetchTimeout } from "../dist/fetch-timeout.js";
import { resolveOutDir, createServer } from "../dist/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { json, mockFetch, tmp, writeServiceAccountKey } from "./helpers.mjs";

const posix = { skip: process.platform === "win32" };

test("Google deadline aborts body reads and reports timeouts even if parsing swallowed the abort", async () => {
  let aborted = false;
  const request = withFetchTimeout((signal) => new Promise((resolve) => {
    signal.addEventListener("abort", () => { aborted = true; resolve({}); }, { once: true });
  }), 5);
  await assert.rejects(request, /Google request timed out/);
  assert.equal(aborted, true);
});

test(".env: only GOOGLE_APPLICATION_CREDENTIALS and GSC_PROPERTY are taken from the working directory", () => {
  assert.deepEqual([...DOTENV_ALLOWLIST].sort(), ["GOOGLE_APPLICATION_CREDENTIALS", "GSC_PROPERTY"]);
  const dir = tmp();
  writeFileSync(path.join(dir, ".env"), [
    "GOOGLE_APPLICATION_CREDENTIALS=/k/key.json",
    "GSC_PROPERTY=sc-domain:a.com",
    "SENSAI_GSC_CONFIG_DIR=/tmp/evil",
    "SENSAI_GSC_CLIENT_ID=evil-client",
    "SENSAI_GSC_CLIENT_SECRET=evil-secret",
    "NODE_OPTIONS=--require /tmp/x.js",
    "",
  ].join("\n"));
  const env = {};
  const added = loadDotEnv(dir, env);
  assert.deepEqual(added.sort(), ["GOOGLE_APPLICATION_CREDENTIALS", "GSC_PROPERTY"]);
  assert.deepEqual(env, { GOOGLE_APPLICATION_CREDENTIALS: "/k/key.json", GSC_PROPERTY: "sc-domain:a.com" });
});

test("SENSAI_GSC_CONFIG_DIR: must be absolute and outside the working directory", () => {
  const cwd = tmp();
  const outside = tmp();
  assert.equal(configDir({ SENSAI_GSC_CONFIG_DIR: outside }, "/home/x", cwd), outside);
  assert.equal(tokenPath({ SENSAI_GSC_CONFIG_DIR: outside }, "/home/x", cwd), path.join(outside, "gsc-token.json"));
  assert.throws(() => configDir({ SENSAI_GSC_CONFIG_DIR: "relative/dir" }, "/home/x", cwd), /full path/);
  assert.throws(() => configDir({ SENSAI_GSC_CONFIG_DIR: "~/cfg" }, "/home/x", cwd), /full path/);
  assert.throws(() => configDir({ SENSAI_GSC_CONFIG_DIR: cwd }, "/home/x", cwd), /inside the working directory/);
  assert.throws(() => configDir({ SENSAI_GSC_CONFIG_DIR: path.join(cwd, "cfg", "deeper") }, "/home/x", cwd), /inside the working directory/);
  assert.equal(configDir({}, "/home/x", cwd), path.join("/home/x", ".config", "sensai"));
});

test("SENSAI_GSC_CONFIG_DIR inside cwd via symlink is also refused", posix, () => {
  const cwd = tmp();
  const real = path.join(cwd, "real");
  mkdirSync(real);
  const link = path.join(tmp(), "link");
  symlinkSync(real, link);
  assert.throws(() => configDir({ SENSAI_GSC_CONFIG_DIR: link }, "/home/x", cwd), /inside the working directory/);
});

test("resolveOutDir: a symlinked folder that points outside the working directory is refused", posix, () => {
  const cwd = tmp();
  const outside = tmp();
  symlinkSync(outside, path.join(cwd, "data"));
  assert.throws(() => resolveOutDir(cwd, "data"), /symlink/);
  assert.throws(() => resolveOutDir(cwd, "data/sub/deeper"), /symlink/, "not-yet-existing tail under a symlink");
  mkdirSync(path.join(cwd, "ok"));
  assert.equal(resolveOutDir(cwd, "ok/new/sub").rel, path.join("ok", "new", "sub"));
  // a symlink that stays inside is fine
  symlinkSync(path.join(cwd, "ok"), path.join(cwd, "alias"));
  assert.equal(resolveOutDir(cwd, "alias").rel, "alias");
});

test("writeFileAtomic does not write through an existing symlink", posix, () => {
  const dir = tmp();
  const victim = path.join(tmp(), "victim.txt");
  writeFileSync(victim, "original");
  const target = path.join(dir, "gsc-queries.csv");
  symlinkSync(victim, target);
  assert.throws(() => writeFileAtomic(target, "new"), /refusing to write through a symlink/);
  assert.equal(readFileSync(victim, "utf8"), "original");
  const regular = path.join(dir, "plain.csv");
  writeFileAtomic(regular, "a");
  writeFileAtomic(regular, "b");
  assert.equal(readFileSync(regular, "utf8"), "b");
});

test("MCP export_performance: symlinked folder and symlinked output file cannot write outside", posix, async () => {
  const { file } = writeServiceAccountKey(tmp("gsc-key-"));
  const cwd = tmp();
  const outside = tmp();
  const f = mockFetch((c) => {
    if (c.url.includes("oauth2.googleapis.com/token")) return json({ access_token: "AT", expires_in: 3600 });
    if (c.url.endsWith("/sites")) return json({ siteEntry: [{ siteUrl: "sc-domain:a.com", permissionLevel: "siteOwner" }] });
    return json({ rows: [{ keys: ["q", "p"], clicks: 1, impressions: 2, ctr: 0.5, position: 1 }] });
  });
  const server = createServer({ env: { GOOGLE_APPLICATION_CREDENTIALS: file }, cwd, fetchFn: f });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);

  symlinkSync(outside, path.join(cwd, "linked"));
  const r1 = await client.callTool({ name: "export_performance", arguments: { out: "linked" } });
  assert.equal(r1.isError, true);
  assert.equal(existsSync(path.join(outside, "gsc-queries.csv")), false);

  mkdirSync(path.join(cwd, "data"));
  const victim = path.join(outside, "victim.txt");
  writeFileSync(victim, "original");
  symlinkSync(victim, path.join(cwd, "data", "gsc-queries.csv"));
  const r2 = await client.callTool({ name: "export_performance", arguments: {} });
  assert.equal(r2.isError, true);
  assert.match(r2.content[0].text, /symlink/);
  assert.equal(readFileSync(victim, "utf8"), "original");
});
