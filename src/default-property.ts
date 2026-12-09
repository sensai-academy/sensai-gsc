import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { configDir } from "./paths.js";
import { PLATFORM_PROPERTY_PREFIX } from "./property.js";

/** Operator-managed preference; the MCP server never writes config or guesses from project files. */
export function configuredDefault(env: Record<string, string | undefined>, cwd: string) {
  if (env.GSC_PROPERTY) return { property: env.GSC_PROPERTY, source: "GSC_PROPERTY" as const };
  try {
    const file = path.join(configDir(env, undefined, cwd), "gsc-default-property.json");
    const st = lstatSync(file);
    if (!st.isFile() || st.nlink !== 1 || st.size > 4096) return;
    const property: unknown = JSON.parse(readFileSync(file, "utf8"))?.property;
    if (typeof property !== "string" || /\s/.test(property)) return;
    const url = /^https?:\/\//.test(property) ? new URL(property) : undefined;
    const platform = property.startsWith(PLATFORM_PROPERTY_PREFIX) && property.length > PLATFORM_PROPERTY_PREFIX.length;
    if (platform || /^sc-domain:[^/:?#]+$/.test(property) || url && !url.username && !url.password) return { property, source: "remembered" as const };
  } catch { /* Missing or invalid optional config is not an auth failure. */ }
}
