import { lstatSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { UserError } from "./errors.js";

type Env = Record<string, string | undefined>;

/**
 * `~/.config/sensai` (Windows: `%USERPROFILE%\.config\sensai`). Override with SENSAI_GSC_CONFIG_DIR, which must be
 * an absolute path outside the working directory (tokens must not end up inside a project folder).
 */
export function configDir(env: Env = process.env, home: string = os.homedir(), cwd: string = process.cwd()): string {
  const override = env.SENSAI_GSC_CONFIG_DIR;
  if (!override) return path.join(home, ".config", "sensai");
  if (override.startsWith("~") || !path.isAbsolute(override)) {
    throw new UserError(`SENSAI_GSC_CONFIG_DIR is not a full path: ${override}`, "use an absolute path outside your project folder");
  }
  const rel = path.relative(realOrSelf(cwd), realOrSelf(override));
  if (!isOutside(rel)) {
    throw new UserError("SENSAI_GSC_CONFIG_DIR is inside the working directory", "use a folder outside your project, e.g. ~/.config/sensai");
  }
  return override;
}

export function tokenPath(env: Env = process.env, home: string = os.homedir(), cwd: string = process.cwd()): string {
  return path.join(configDir(env, home, cwd), "gsc-token.json");
}

/** realpath of the deepest existing ancestor, with the not-yet-existing tail appended. */
export function realOrSelf(p: string): string {
  const abs = path.resolve(p);
  let cur = abs;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync(cur), ...tail.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

function isOutside(relative: string): boolean {
  return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

/** Exports cannot escape cwd, even via an existing symlink to a parent directory. */
export function resolveOutDir(cwd: string, out: string, noSymlinks = false, maxRelativeLength = Infinity): { abs: string; rel: string } {
  if (!out || out.startsWith("~") || out.includes("\0")) throw new UserError("out must be a folder inside the working directory", "use a name like data or exports/gsc");
  const abs = path.resolve(cwd, out);
  const lexical = path.relative(cwd, abs);
  if (isOutside(lexical)) throw new UserError("out must stay inside the working directory", "use a name like data or exports/gsc");
  const rel = lexical || ".";
  if (rel.length > maxRelativeLength) throw new UserError(`out is longer than ${maxRelativeLength} characters relative to the working directory`, "use a shorter folder such as data or exports/gsc");
  const inside = path.relative(realOrSelf(cwd), realOrSelf(abs));
  if (isOutside(inside)) {
    throw new UserError("out resolves outside the working directory (symlink)", "use a normal folder inside the working directory");
  }
  if (noSymlinks) {
    for (let dir = abs; dir !== path.resolve(cwd); dir = path.dirname(dir)) assertNotSymlink(dir);
  }
  return { abs, rel };
}

export function assertNotSymlink(p: string): void {
  try {
    if (lstatSync(p).isSymbolicLink()) throw new UserError(`refusing to write through a symlink: ${p}`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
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
