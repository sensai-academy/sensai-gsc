import { existsSync } from "node:fs";
import path from "node:path";
import { resolveCredentials } from "./auth/credentials.js";
import type { FetchFn } from "./auth/service-account.js";
import { describeError } from "./errors.js";
import { FILES } from "./export.js";
import { GscClient } from "./gsc/api.js";
import { metaPath, readMeta, writeMeta, type Meta } from "./meta.js";
import { selectProperty, usableSites } from "./property.js";
import { runSafetyChecks } from "./safety.js";

type Env = Record<string, string | undefined>;

export interface CheckOptions {
  cwd: string;
  env: Env;
  outDir: string;
  property?: string | undefined;
  demo?: boolean;
  fetchFn?: FetchFn;
  tokenPath?: string;
  log: (line: string) => void;
}

/** Returns the number of FAIL lines. */
export async function runCheck(o: CheckOptions): Promise<number> {
  let failed = 0;
  const ok = (m: string) => o.log(`  OK    ${m}`);
  const warn = (m: string) => o.log(`  WARN  ${m}`);
  const fail = (m: string, fix?: string) => {
    failed++;
    o.log(`  FAIL  ${m}`);
    if (fix) o.log(`        Fix: ${fix}`);
  };
  const out = path.resolve(o.cwd, o.outDir);
  const mp = metaPath(out);
  const recordCheck = (fields: Meta) => {
    if (readMeta(mp).retrieved_at || Object.values(FILES).some((file) => existsSync(path.join(out, file)))) {
      warn(`left ${path.join(o.outDir, "gsc-meta.json")} unchanged to preserve existing export provenance; use a different --out folder to save this check`);
      return;
    }
    writeMeta(mp, fields);
    ok(`wrote ${path.join(o.outDir, "gsc-meta.json")}`);
  };

  o.log("sensai-gsc check\n");
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 18) {
    fail(`Node ${process.versions.node} is too old`, "install Node 18 or newer");
    return failed;
  }
  ok(`Node ${process.versions.node}`);

  if (o.demo) {
    recordCheck({ mode: "demo", status: "skipped (mode=demo)", checked_at: new Date().toISOString() });
    o.log("\nskipped (mode=demo) - use `sensai-gsc export --demo` to create the synthetic demo data.");
    return failed;
  }

  try {
    const creds = resolveCredentials({ env: o.env, ...(o.fetchFn ? { fetchFn: o.fetchFn } : {}), ...(o.tokenPath ? { tokenPath: o.tokenPath } : {}) });
    ok(`credentials: ${creds.label}`);

    if (creds.mode === "service_account" && creds.keyPath) {
      for (const r of runSafetyChecks({ cwd: o.cwd, keyPath: creds.keyPath })) {
        if (r.level === "ok") ok(r.message);
        else if (r.level === "warn") warn(r.message);
        else fail(r.message, r.fix);
      }
      if (failed) {
        o.log(`\n${failed} problem(s) above. Fix them before connecting to Google.`);
        return failed;
      }
    }

    const gsc = new GscClient({ getAccessToken: () => creds.getAccessToken(), ...(o.fetchFn ? { fetchFn: o.fetchFn } : {}) });
    await creds.getAccessToken();
    ok("Google accepted the credentials (read-only scope)");

    const sites = usableSites(await gsc.listSites());
    if (sites.length) {
      o.log("\n  Properties this account can read:");
      for (const s of sites) {
        const profile = s.platformProperty;
        o.log(`    ${s.siteUrl}  (${s.permissionLevel})${profile ? `  ${profile.platform}${profile.handle ? ` ${profile.handle}` : ""}` : ""}`);
      }
      o.log("");
    }
    const preferred = o.property || o.env.GSC_PROPERTY;
    const example = sites[0];
    if (!preferred && sites.length > 1 && example) {
      const name = example.siteUrl;
      const arg = /^[a-z0-9._:/@-]+$/i.test(name) ? name : `'${name.replaceAll("'", "'\\''")}'`;
      o.log("  INFO  several properties: choose one for export");
      o.log(`        Next: sensai-gsc check --property ${arg}`);
      o.log(`        Or set GSC_PROPERTY=${name} in .env`);
      return failed;
    }
    const chosen = selectProperty(sites, preferred);
    if (chosen.permissionLevel !== "siteRestrictedUser") {
      warn(`permission is ${chosen.permissionLevel} - Restricted is enough for read-only use`);
    }
    recordCheck({
      property: chosen.siteUrl,
      permission_level: chosen.permissionLevel,
      ...(chosen.platformProperty ? { platformProperty: chosen.platformProperty } : {}),
      auth: creds.authId,
      checked_at: new Date().toISOString(),
      mode: "own",
    });
    if (sites.length > 1) ok(`property is readable: ${chosen.siteUrl}`);
    else o.log(`\nAll good. Property: ${chosen.siteUrl}`);
  } catch (e) {
    const d = describeError(e);
    fail(d.message, d.fix);
  }
  return failed;
}
