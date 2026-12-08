import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

type Env = Record<string, string | undefined>;

/** Minimal .env parser: KEY=value, optional `export`, quotes, full-line and trailing ` #` comments. */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    const key = m[1] as string;
    let value = (m[2] ?? "").trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.lastIndexOf(quote) > 0) {
      value = value.slice(1, value.lastIndexOf(quote));
    } else {
      value = value.replace(/\s+#.*$/, "");
    }
    out[key] = value;
  }
  return out;
}

/**
 * Only these keys may come from a `.env` in the working directory. A project folder is not trusted to redirect
 * the config folder or to swap the OAuth client, so SENSAI_GSC_CONFIG_DIR, SENSAI_GSC_CLIENT_ID and
 * SENSAI_GSC_CLIENT_SECRET are read from the real process environment only.
 */
export const DOTENV_ALLOWLIST: readonly string[] = ["GOOGLE_APPLICATION_CREDENTIALS", "GSC_PROPERTY"];

/** Loads allowlisted keys from `<cwd>/.env` into `env`. Variables that are already set always win. Returns the keys that were added. */
export function loadDotEnv(cwd: string, env: Env = process.env): string[] {
  const file = path.join(cwd, ".env");
  if (!existsSync(file)) return [];
  const added: string[] = [];
  for (const [k, v] of Object.entries(parseDotEnv(readFileSync(file, "utf8")))) {
    if (!DOTENV_ALLOWLIST.includes(k)) continue;
    if (env[k] === undefined || env[k] === "") {
      env[k] = v;
      added.push(k);
    }
  }
  return added;
}
