#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { resolveCredentials } from "./auth/credentials.js";
import { resolveOAuthClient } from "./auth/client.js";
import { loginHeadless, loginWithBrowser, refreshAccessToken, revokeToken } from "./auth/oauth.js";
import { deleteToken, readToken, writeToken } from "./auth/token-store.js";
import { runCheck } from "./check.js";
import { loadDotEnv } from "./dotenv.js";
import { describeError } from "./errors.js";
import { runDemoExport, runExport, type ExportSummary } from "./export.js";
import { GscClient } from "./gsc/api.js";
import { readMeta, metaPath } from "./meta.js";
import { runMcp } from "./mcp.js";
import { assertFullPath, tokenPath } from "./paths.js";
import { selectProperty } from "./property.js";
import { VERSION } from "./version.js";
import { windowsBrowserCommand } from "./windows.js";
import path from "node:path";

const HELP = `sensai-gsc ${VERSION} - read-only Google Search Console for AI agents (by SensAI Academy, https://sensai.io)

Usage:
  sensai-gsc auth login [--no-browser] [--client-secret <path>]   sign in with Google (read-only scope)
  sensai-gsc auth status                                           who is signed in, and how
  sensai-gsc auth logout                                           revoke the login and delete the saved token
  sensai-gsc check [--property P] [--out data] [--demo]            verify access, pick the property, write gsc-meta.json
  sensai-gsc export [--property P] [--days 90] [--end-offset 3] [--out data] [--demo]
                                                                   write gsc-queries.csv, gsc-pages.csv, gsc-query-page.csv, gsc-meta.json
  sensai-gsc mcp                                                   start the MCP server (stdio)
  sensai-gsc --help | --version

With no arguments (and no terminal attached) the MCP server starts, so MCP configs can be:
  {"command":"npx","args":["-y","@sensaiio/gsc"]}

Service account mode: set GOOGLE_APPLICATION_CREDENTIALS to the FULL path of the key JSON (no ~).
Both GOOGLE_APPLICATION_CREDENTIALS and GSC_PROPERTY can live in a .env file in the current folder.
`;

const log = (line: string): void => console.log(line);

function openUrl(url: string): void {
  // Argument arrays only, never a shell string.
  const command: [string, string[]] | undefined =
    process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? windowsBrowserCommand(url)
    : ["xdg-open", [url]];
  if (!command) {
    log("Could not open a browser automatically. Use the link above.");
    return;
  }
  const [cmd, args] = command;
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => log("Could not open a browser automatically. Use the link above."));
    child.unref();
  } catch {
    log("Could not open a browser automatically. Use the link above.");
  }
}

function readLine(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(prompt, (a) => { rl.close(); resolve(a); }));
}

function printSummary(s: ExportSummary): void {
  log(`${s.mode === "demo" ? "DEMO (synthetic data, fictional site)" : "Exported"} ${s.property}`);
  log(`  period:       ${s.date_from} to ${s.date_to} (inclusive)`);
  log(`  data_state:   ${s.data_state}   search_type: ${s.search_type}`);
  log(`  total_clicks: ${s.total_clicks}`);
  for (const [name, f] of Object.entries(s.files)) log(`  ${f.path}  ${f.rows} rows  (${name})`);
  log(`  provenance:   ${s.meta_path}`);
}

async function authCommand(sub: string | undefined, rest: string[], env: Record<string, string | undefined>): Promise<number> {
  const { values } = parseArgs({
    args: rest,
    options: { "no-browser": { type: "boolean" }, "client-secret": { type: "string" } },
    strict: true,
  });
  const file = tokenPath(env);
  if (sub === "login") {
    const clientPath = values["client-secret"];
    if (clientPath) assertFullPath(clientPath, "--client-secret");
    const client = resolveOAuthClient({ clientSecretPath: clientPath, env });
    const result = values["no-browser"]
      ? await loginHeadless({ client, readLine, log })
      : await loginWithBrowser({ client, openUrl, log });
    writeToken(file, result.token);
    log(`\nSigned in. Read-only login saved to ${file}`);
    log("Next: sensai-gsc check");
    return 0;
  }
  if (sub === "status") {
    if (env.GOOGLE_APPLICATION_CREDENTIALS) {
      const c = resolveCredentials({ env });
      log(`mode: service account (GOOGLE_APPLICATION_CREDENTIALS takes precedence over a saved login)`);
      log(`account: ${c.serviceAccountEmail}`);
      log(`key file: ${c.keyPath}`);
      await c.getAccessToken();
      log("Google accepts the key: yes");
      return 0;
    }
    const t = readToken(file);
    if (!t) {
      log("not signed in. Run: sensai-gsc auth login");
      return 1;
    }
    log("mode: OAuth login (saved refresh token)");
    log(`token file: ${file}`);
    log(`signed in at: ${t.created_at}`);
    log(`scope: ${t.scope}`);
    log(`oauth client: ${t.client_id.slice(0, 12)}...`);
    await refreshAccessToken({ clientId: t.client_id, clientSecret: t.client_secret, refreshToken: t.refresh_token });
    log("Google accepts the saved login: yes");
    return 0;
  }
  if (sub === "logout") {
    const t = readToken(file);
    if (!t) {
      log("no saved login found. Nothing to do.");
      return 0;
    }
    const revoked = await revokeToken(t.refresh_token);
    deleteToken(file);
    log(revoked ? "Login revoked at Google and the saved token deleted." : "Saved token deleted. Could not confirm revocation at Google - remove the app at https://myaccount.google.com/permissions to be sure.");
    return 0;
  }
  log(HELP);
  return 1;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const env = process.env;
  const cwd = process.cwd();

  if (argv.length === 0 && process.stdin.isTTY) {
    log(HELP);
    return 0;
  }
  const [command, ...rest] = argv;
  if (command === "--help" || command === "-h" || command === "help") { log(HELP); return 0; }
  if (command === "--version" || command === "-v") { log(VERSION); return 0; }

  loadDotEnv(cwd, env);

  if (command === undefined || command === "mcp") {
    await runMcp({ env, cwd });
    return -1; // keep running
  }
  if (command === "auth") return authCommand(rest[0], rest.slice(1), env);

  if (command === "check") {
    const { values } = parseArgs({ args: rest, options: { property: { type: "string" }, out: { type: "string", default: "data" }, demo: { type: "boolean" } }, strict: true });
    const failed = await runCheck({ cwd, env, outDir: values.out as string, property: values.property, demo: values.demo === true, log });
    return failed ? 1 : 0;
  }

  if (command === "export") {
    const { values } = parseArgs({
      args: rest,
      options: {
        property: { type: "string" },
        days: { type: "string", default: "90" },
        "end-offset": { type: "string", default: "3" },
        out: { type: "string", default: "data" },
        demo: { type: "boolean" },
        "no-csv-guard": { type: "boolean" },
      },
      strict: true,
    });
    const out = values.out as string;
    if (values.demo) {
      printSummary(runDemoExport(out, new Date(), cwd));
      return 0;
    }
    const creds = resolveCredentials({ env });
    const gsc = new GscClient({ getAccessToken: () => creds.getAccessToken() });
    let property = values.property || env.GSC_PROPERTY;
    if (!property) {
      const m = readMeta(metaPath(path.resolve(cwd, out)));
      if (m.mode === "own" && typeof m.property === "string") property = m.property;
    }
    if (!property) property = selectProperty(await gsc.listSites()).siteUrl;
    const summary = await runExport({
      gsc, property, days: Number(values.days), endOffset: Number(values["end-offset"]),
      outDir: out, cwd, authId: creds.authId, csvGuard: !values["no-csv-guard"],
    });
    printSummary(summary);
    return 0;
  }

  log(HELP);
  return 1;
}

main()
  .then((code) => {
    if (code >= 0) process.exitCode = code;
  })
  .catch((e) => {
    const d = describeError(e);
    console.error(`  FAIL  ${d.message}`);
    if (d.fix) console.error(`        Fix: ${d.fix}`);
    process.exitCode = 1;
  });
