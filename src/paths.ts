import os from "node:os";
import path from "node:path";
import { UserError } from "./errors.js";

type Env = Record<string, string | undefined>;

/** `~/.config/sensai` (Windows: `%USERPROFILE%\.config\sensai`). Override with SENSAI_GSC_CONFIG_DIR. */
export function configDir(env: Env = process.env, home: string = os.homedir()): string {
  return env.SENSAI_GSC_CONFIG_DIR || path.join(home, ".config", "sensai");
}

export function tokenPath(env: Env = process.env, home: string = os.homedir()): string {
  return path.join(configDir(env, home), "gsc-token.json");
}

/** MCP clients do not expand `~` and run in unknown working directories, so only full paths are accepted. */
export function assertFullPath(p: string, what: string): string {
  if (p.startsWith("~") || !path.isAbsolute(p)) {
    throw new UserError(
      `${what} is not a full path: ${p}`,
      "write the full path, e.g. /Users/you/.config/sensai/gsc-service-account.json - MCP clients do not expand ~",
    );
  }
  return p;
}
