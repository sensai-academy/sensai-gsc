#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { z } from "zod";
import { authStatus, resolveCredentials } from "./auth/credentials.js";
import { resolveOAuthClient } from "./auth/client.js";
import { loginHeadless, loginWithBrowser, refreshAccessToken, revokeToken } from "./auth/oauth.js";
import { deleteToken, readToken, writeToken } from "./auth/token-store.js";
import { runCheck } from "./check.js";
import { loadDotEnv } from "./dotenv.js";
import { describeError, UserError } from "./errors.js";
import { customExportSchema, runCustomExport, runDemoExport, runExport, type ExportSummary } from "./export.js";
import { GscClient } from "./gsc/api.js";
import { analyticsRequest, pageFields, performancePage, relativeRange, sliceFields, validateSlice } from "./gsc/analytics.js";
import { readMeta, metaPath } from "./meta.js";
import { runMcp } from "./mcp.js";
import { assertFullPath, resolveOutDir, tokenPath } from "./paths.js";
import { httpUrl, inspectPropertyUrl, languageCodeField, selectProperty, usableSites } from "./property.js";
import { applyClient, defaultContext, describeClients, entryPreview, parseClientName, parseSelection, type ClientId, type ClientResult } from "./install.js";
import { installSkills, listBundledSkills, SKILL_AGENTS, skillTargets, type SkillAgent } from "./skills.js";
import { VERSION } from "./version.js";
import { windowsBrowserCommand } from "./windows.js";
import path from "node:path";

const HELP = `sensai-gsc ${VERSION} - read-only Google Search Console for AI agents (by SensAI Academy, https://sensai.io)

Usage:
  sensai-gsc install [--yes] [--client NAME ...] [--dry-run] [--no-login] [--no-browser]
                                                                   sign in if needed, then add gsc to your MCP clients
  sensai-gsc uninstall [--yes] [--client NAME ...] [--dry-run]    remove only the gsc entries (same as install --remove)
  sensai-gsc auth login [--no-browser] [--client-secret <path>]   sign in only (no access check or export)
  sensai-gsc auth status                                           who is signed in, and how
  sensai-gsc auth logout                                           revoke the login and delete the saved token
  sensai-gsc check [--property P] [--out data] [--demo]            verify access, pick the property, write gsc-meta.json
  sensai-gsc export [--property P] [--days 90] [--end-offset 3] [--out data] [--demo]
                                                                   write gsc-queries.csv, gsc-pages.csv, gsc-query-page.csv, gsc-meta.json
    Custom slice: [--name NAME] [--dimensions query,country] [--filter 'country equals pol' ...]
                  [--filter-list 'country pol,fra' ...] [--search-type TYPE] [--scope overall|generativeAi] [--aggregation-type TYPE]
                  [--data-state STATE] [--start-date YYYY-MM-DD --end-date YYYY-MM-DD]
                  [--dimension-filter-groups JSON]
    CSV option:   [--no-csv-guard]
  sensai-gsc properties [--property P | --include-unverified]     list properties or get one, as JSON
  sensai-gsc query [--property P] [--row-limit N] [--start-row N] [--order-by METRIC[:asc|desc]]
                   [--dimension-filter-groups JSON] [analytics slice flags above]  performance JSON
  sensai-gsc sitemaps [--property P] [--sitemap-index URL | --feedpath URL]  list or get sitemaps as JSON
  sensai-gsc inspect-url URL [--property P] [--language-code LANG]  indexed URL Inspection result as JSON
  sensai-gsc mcp                                                   start the MCP server (stdio)
  sensai-gsc skills list                                           list the bundled Agent Skills
  sensai-gsc skills install [--agent claude|codex|all] [--project | --dir PATH]
                                                                   copy the skills to ~/.claude/skills and/or ~/.agents/skills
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
  log(`  data_state:   ${s.data_state}   search_type: ${s.search_type}${s.scope ? `   scope: ${s.scope}` : ""}`);
  if (s.warning) console.error(`  WARN  ${s.warning}`);
  log(`  total_clicks: ${s.total_clicks}`);
  for (const [name, f] of Object.entries(s.files)) log(`  ${f.path}  ${f.rows} rows  (${name})`);
  log(`  provenance:   ${s.meta_path}`);
}

function parseFilter(raw: string) {
  const match = /^(\S+)\s+(\S+)\s+([\s\S]+)$/.exec(raw);
  if (!match) throw new UserError("--filter must be 'dimension operator expression', e.g. 'country equals pol'");
  const [, dimension, operator, expression] = match;
  return { dimension, operator, expression };
}

function parseFilterList(raw: string) {
  const match = /^(\S+)\s+(.+)$/.exec(raw);
  if (!match) throw new UserError("--filter-list must be 'dimension value,value,...', e.g. 'country pol,fra'");
  const [, dimension, values] = match;
  return { dimension, expressions: values!.split(",").map((v) => v.trim()) };
}

const sliceOptions = {
  dimensions: { type: "string" },
  filter: { type: "string", multiple: true },
  "filter-list": { type: "string", multiple: true },
  "dimension-filter-groups": { type: "string" },
  "search-type": { type: "string" },
  scope: { type: "string" },
  "aggregation-type": { type: "string" },
  "data-state": { type: "string" },
  "start-date": { type: "string" },
  "end-date": { type: "string" },
} as const;

function sliceArgs(values: Partial<Record<Exclude<keyof typeof sliceOptions, "filter" | "filter-list">, string>> & {
  filter?: string[] | undefined; "filter-list"?: string[] | undefined;
}) {
  const filters = values.filter?.map(parseFilter);
  const filterLists = values["filter-list"]?.map(parseFilterList);
  let groups: unknown;
  if (values["dimension-filter-groups"] !== undefined) {
    if (filters || filterLists) throw new UserError("Use --dimension-filter-groups without --filter or --filter-list");
    try { groups = JSON.parse(values["dimension-filter-groups"]); }
    catch { throw new UserError("--dimension-filter-groups must be a JSON array of filter groups"); }
  }
  return {
    dimensions: values.dimensions === "" ? [] : values.dimensions?.split(",").map((d) => d.trim()),
    ...(groups !== undefined ? { dimensionFilterGroups: groups } : filterLists ? { dimensionFilterGroups: [{ filters, filterLists }] } : { filters }),
    searchType: values["search-type"],
    scope: values.scope,
    aggregationType: values["aggregation-type"],
    dataState: values["data-state"],
    startDate: values["start-date"],
    endDate: values["end-date"],
  };
}

function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new UserError(parsed.error.issues.map((i) => i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message).join("; "));
}

async function readCommand(command: string, rest: string[], env: Record<string, string | undefined>): Promise<number> {
  const base = { property: { type: "string" } } as const;
  const client = () => {
    const creds = resolveCredentials({ env });
    return new GscClient({ getAccessToken: () => creds.getAccessToken() });
  };
  const pick = async (g: GscClient, requested?: string) => requested || env.GSC_PROPERTY || selectProperty(await g.listSites()).siteUrl;
  const print = (value: unknown) => log(JSON.stringify(value, null, 2));
  if (command === "properties") {
    const { values } = parseArgs({ args: rest, options: { ...base, "include-unverified": { type: "boolean" } } });
    const g = client();
    const all = async () => {
      const sites = await g.listSites();
      return { properties: values["include-unverified"] ? sites : usableSites(sites) };
    };
    print(values.property ? await g.getSite(values.property) : await all());
  } else if (command === "sitemaps") {
    const { values } = parseArgs({ args: rest, options: { ...base, "sitemap-index": { type: "string" }, feedpath: { type: "string" } } });
    if (values.feedpath && values["sitemap-index"]) throw new UserError("Use --sitemap-index or --feedpath, not both");
    const url = parseInput(httpUrl.optional(), values.feedpath ?? values["sitemap-index"]);
    const g = client();
    const property = await pick(g, values.property);
    print(values.feedpath ? await g.getSitemap(property, url!) : { sitemaps: await g.listSitemaps(property, url) });
  } else if (command === "inspect-url") {
    const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { ...base, "language-code": { type: "string" } } });
    if (positionals.length !== 1) throw new UserError("Pass one full HTTP or HTTPS URL to inspect-url");
    const url = parseInput(httpUrl, positionals[0]);
    const language = parseInput(languageCodeField, values["language-code"]);
    const g = client();
    print(await inspectPropertyUrl(g, await pick(g, values.property), url, language));
  } else {
    const { values } = parseArgs({ args: rest, options: {
      ...base, ...sliceOptions, days: { type: "string" }, "end-offset": { type: "string" },
      "row-limit": { type: "string" }, "start-row": { type: "string" }, "order-by": { type: "string" },
    } });
    const number = (s?: string) => s === undefined ? undefined : s.trim() ? Number(s) : NaN;
    const order = values["order-by"]?.split(":");
    if (order && order.length > 2) throw new UserError("Use --order-by METRIC[:asc|desc]");
    const args = parseInput(sliceFields.extend({ ...relativeRange, ...pageFields }).superRefine(validateSlice), {
      ...sliceArgs(values), days: number(values.days), endOffset: number(values["end-offset"]),
      rowLimit: number(values["row-limit"]), startRow: number(values["start-row"]),
      orderBy: order ? { metric: order[0], direction: order[1] } : undefined,
    });
    const { req, scopeWarning } = analyticsRequest(args, 28);
    if (scopeWarning) console.error(`  WARN  ${scopeWarning}`);
    const g = client();
    const property = await pick(g, values.property);
    const page = await performancePage(g, property, req, args);
    const startRow = args.startRow ?? 0;
    print({ property, ...req, ...page, rowLimit: args.rowLimit, startRow,
      nextStartRow: page.hasMore ? startRow + page.rows.length : null, ...(args.orderBy ? { orderBy: args.orderBy } : {}) });
  }
  return 0;
}

/** The `auth login` flow: browser (or --no-browser paste) sign-in, then save the token. Fetches no Search Console data. */
async function signIn(opts: { noBrowser: boolean; clientSecret?: string | undefined }, env: Record<string, string | undefined>): Promise<void> {
  const file = tokenPath(env);
  if (opts.clientSecret) assertFullPath(opts.clientSecret, "--client-secret");
  const client = resolveOAuthClient({ clientSecretPath: opts.clientSecret, env });
  const result = opts.noBrowser
    ? await loginHeadless({ client, readLine, log })
    : await loginWithBrowser({ client, openUrl, log });
  writeToken(file, result.token);
  log(`\nSigned in with Google (read-only Search Console access).\nLogin saved to ${file}`);
}

const OUTCOME_LABEL: Record<ClientResult["outcome"], string> = {
  added: "added", exists: "already set", removed: "removed", absent: "not present", "would-add": "would add",
  "would-remove": "would remove", skipped: "skipped", failed: "FAILED",
};

async function installCommand(rest: string[], env: Record<string, string | undefined>, removeDefault: boolean): Promise<number> {
  const { values } = parseArgs({
    args: rest,
    options: {
      yes: { type: "boolean", short: "y" }, client: { type: "string", multiple: true }, "dry-run": { type: "boolean" },
      "no-login": { type: "boolean" }, "no-browser": { type: "boolean" }, "client-secret": { type: "string" }, remove: { type: "boolean" },
    },
    strict: true,
  });
  const remove = removeDefault || values.remove === true;
  const dryRun = values["dry-run"] === true;
  if (remove && (values["no-browser"] || values["client-secret"])) throw new UserError("uninstall does not sign in; drop --no-browser and --client-secret");
  const requested = values.client?.map(parseClientName);
  const interactive = !values.yes && !requested && !dryRun;
  if (interactive && !process.stdin.isTTY) {
    throw new UserError("no terminal to ask which clients to change", `rerun with --yes (all detected clients), --client NAME or --dry-run, e.g. npx -y @sensaiio/gsc ${remove ? "uninstall" : "install"} --yes`);
  }

  const ctx = defaultContext(env);
  log(`SensAI GSC ${remove ? "uninstall" : "install"}${dryRun ? " (dry run: nothing is changed)" : ""}\n`);

  if (!remove) {
    const status = authStatus(env);
    if (status.signedIn) {
      log(status.mode === "service_account"
        ? "Google: using the service account from GOOGLE_APPLICATION_CREDENTIALS. Skipping login."
        : "Google: already signed in. Skipping login (run `npx @sensaiio/gsc auth login` to sign in again).");
    } else if (values["no-login"]) {
      log("Google: not signed in. Skipping login (--no-login). Run `npx @sensaiio/gsc auth login` before using the tools.");
    } else if (dryRun) {
      log(`Google: not signed in. Would run: npx @sensaiio/gsc auth login${values["no-browser"] ? " --no-browser" : ""}`);
    } else {
      log("Google: not signed in. Starting the same sign-in as `auth login` (read-only access; no data is fetched).\n");
      await signIn({ noBrowser: values["no-browser"] === true, clientSecret: values["client-secret"] }, env);
    }
    log("");
  }

  const all = describeClients(ctx);
  const wanted = new Set<ClientId>(requested ?? all.filter((c) => c.detected).map((c) => c.id));
  log("MCP clients on this computer:");
  for (const c of all) {
    const where = c.cli ? `${c.label === "Codex" ? "codex" : "claude"} CLI` : c.file ?? "";
    log(`  ${c.detected ? "found    " : "not found"}  ${c.label.padEnd(15)}${c.detected ? where : ""}`);
  }
  log("");

  let targets = all.filter((c) => wanted.has(c.id));
  if (!targets.length) {
    log("No supported MCP client was found. Connect another client by hand with:");
    log(`  command: ${entryPreview(ctx.platform)}`);
    log("See https://github.com/sensai-academy/sensai-gsc#connect-an-mcp-client");
    return 0;
  }
  if (interactive) {
    log(`${remove ? "Remove gsc from" : "Add gsc to"}:`);
    targets.forEach((c, i) => log(`  ${i + 1}. ${c.label}`));
    log(remove ? "" : `  (server command: ${entryPreview(ctx.platform)})`);
    let picks: number[] | undefined;
    while (!picks) {
      picks = parseSelection(await readLine(`All ${targets.length} selected. Press Enter to confirm, n for none, or numbers like 1,3: `), targets.length);
      if (!picks) log("Please answer with Enter, n, or numbers from the list.");
    }
    targets = picks.map((i) => targets[i]!);
    log("");
    if (!targets.length) { log("Nothing selected. Nothing was changed."); return 0; }
  }

  const results = targets.map((c) => applyClient(ctx, c, remove ? "remove" : "add", dryRun));
  log(dryRun ? "Dry run (nothing was changed):" : "Summary:");
  for (const r of results) {
    log(`  ${OUTCOME_LABEL[r.outcome].padEnd(13)}${r.label.padEnd(15)}${r.where}`);
    if (r.detail) log(`  ${"".padEnd(28)}${r.detail}`);
    if (r.backup) log(`  ${"".padEnd(28)}backup: ${r.backup}`);
  }
  const failed = results.some((r) => r.outcome === "failed");
  if (dryRun) {
    log(`\nRun again without --dry-run to apply.`);
    return failed ? 1 : 0;
  }
  if (remove) {
    log("\nRestart the changed clients to unload gsc. Your Google login is kept; run `npx @sensaiio/gsc auth logout` to revoke it too.");
    return failed ? 1 : 0;
  }
  const ready = results.filter((r) => r.outcome === "added" || r.outcome === "exists");
  if (ready.length) {
    log("\nRestart or verify:");
    for (const r of ready) log(`  ${r.label}: ${r.verify}`);
    log(`
First prompts to try:
  "Which Search Console properties can you see?"
  "What were my top 10 queries by clicks in the last 28 days?"
  "Which pages lost the most clicks this month compared with last month?"

Optional next step: npx -y @sensaiio/gsc skills install
  copies the bundled Agent Skills (traffic check, CTR opportunities, URL inspection and more) for Claude Code and Codex.`);
  }
  if (failed) log("\nSome clients were not changed. Fix the issue above or add gsc by hand: https://github.com/sensai-academy/sensai-gsc#connect-an-mcp-client");
  return failed ? 1 : 0;
}

async function authCommand(sub: string | undefined, rest: string[], env: Record<string, string | undefined>): Promise<number> {
  const { values } = parseArgs({
    args: rest,
    options: { "no-browser": { type: "boolean" }, "client-secret": { type: "string" } },
    strict: true,
  });
  const file = tokenPath(env);
  if (sub === "login") {
    await signIn({ noBrowser: values["no-browser"] === true, clientSecret: values["client-secret"] }, env);
    log(`
Next steps (optional):
  npx @sensaiio/gsc check [--property P] [--out data] [--demo]
    Verify property access; may write data/gsc-meta.json.
  npx @sensaiio/gsc export [--property P] [--days 90] [--end-offset 3] [--out data] [--demo]
    Defaults: 90 days ending 3 days ago (final); writes data/gsc-*.csv and data/gsc-meta.json.
    See npx @sensaiio/gsc --help for more flags.

For agents (MCP tools):
  auth_status (local by default), list_properties, get_property, query_performance,
  export_performance (writes files), inspect_url, list_sitemaps, get_sitemap, analyze_export.`);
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

function skillsCommand(args: string[], cwd: string): number {
  const [sub, ...rest] = args;
  if (sub === "list") {
    for (const s of listBundledSkills()) log(`${s.name}\t${s.description}`);
    return 0;
  }
  if (sub !== "install") throw new UserError(`unknown skills command: ${sub ?? "(none)"}`, "use `sensai-gsc skills list` or `sensai-gsc skills install`");
  const { values } = parseArgs({ args: rest, options: { agent: { type: "string", default: "all" }, project: { type: "boolean" }, dir: { type: "string" } }, strict: true });
  const agent = values.agent as string;
  if (!(SKILL_AGENTS as readonly string[]).includes(agent)) throw new UserError(`unknown --agent ${agent}`, `use one of: ${SKILL_AGENTS.join(", ")}`);
  if (values.dir !== undefined && values.project) throw new UserError("use either --project or --dir, not both");
  const targets = values.dir !== undefined ? [path.resolve(cwd, values.dir)] : skillTargets(agent as SkillAgent, values.project === true, cwd);
  const done = installSkills(targets);
  for (const d of done) log(`${d.updated ? "updated" : "installed"} ${d.skill} -> ${d.path}`);
  log("Restart or reload your agent to load the skills. They use the gsc MCP server; see https://github.com/sensai-academy/sensai-gsc/tree/main/skills");
  return 0;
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

  if (command === "skills") return skillsCommand(rest, cwd);
  // Before .env loading: MCP clients start the server elsewhere, so only the real environment decides "signed in".
  if (command === "install") return installCommand(rest, env, false);
  if (command === "uninstall") return installCommand(rest, env, true);

  loadDotEnv(cwd, env);

  if (command === undefined || command === "mcp") {
    await runMcp({ env, cwd });
    return -1; // keep running
  }
  if (command === "auth") return authCommand(rest[0], rest.slice(1), env);
  if (["properties", "sitemaps", "inspect-url", "query"].includes(command)) return readCommand(command, rest, env);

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
        name: { type: "string" },
        ...sliceOptions,
      },
      strict: true,
    });
    const out = values.out as string;
    const slice = { name: values.name, ...sliceArgs(values) };
    const days = Number(values.days);
    const endOffset = Number(values["end-offset"]);
    const custom = Object.values(slice).some((value) => value !== undefined);
    if (values.demo) {
      if (custom) throw new UserError("--demo cannot be combined with custom slice flags");
      printSummary(runDemoExport(out, new Date(), cwd));
      return 0;
    }
    const parsed = custom ? customExportSchema.safeParse({ ...slice, days, endOffset }) : undefined;
    if (parsed && !parsed.success) {
      throw new UserError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    }
    const outDir = custom ? resolveOutDir(cwd, out, true).rel : out;
    const creds = resolveCredentials({ env });
    const gsc = new GscClient({ getAccessToken: () => creds.getAccessToken() });
    let property = values.property || env.GSC_PROPERTY;
    if (!property) {
      const m = readMeta(metaPath(path.resolve(cwd, outDir)));
      if (m.mode === "own" && typeof m.property === "string") property = m.property;
    }
    const options = { gsc, property, outDir, cwd, authId: creds.authId, csvGuard: !values["no-csv-guard"] };
    const summary = parsed
      ? await runCustomExport(options, parsed.data)
      : await runExport({ ...options, days, endOffset });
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
