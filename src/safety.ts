import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { windowsGit } from "./windows.js";

export interface CheckResult {
  level: "ok" | "warn" | "fail";
  message: string;
  fix?: string;
}

const ok = (message: string): CheckResult => ({ level: "ok", message });
const warn = (message: string): CheckResult => ({ level: "warn", message });
const fail = (message: string, fix?: string): CheckResult => (fix ? { level: "fail", message, fix } : { level: "fail", message });

function runGit(executable: string | undefined, cwd: string, ...args: string[]): string | null {
  if (!executable) return null;
  try {
    return execFileSync(executable, ["-c", "core.fsmonitor=false", ...args], { cwd, stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).toString().trim();
  } catch {
    return null;
  }
}

/**
 * Service-account safety checks (ported from the SensAI Global lesson 1.4 script):
 * .env ignored by git, key outside the repo, key readable only by you, no private key in tracked files or history.
 */
export function runSafetyChecks(opts: { cwd: string; keyPath: string; platform?: NodeJS.Platform }): CheckResult[] {
  const results: CheckResult[] = [];
  const platform = opts.platform ?? process.platform;
  const executable = platform === "win32" ? windowsGit() : "git";
  const git = (...args: string[]) => runGit(executable, opts.cwd, ...args);
  const repoRoot = git("rev-parse", "--show-toplevel");
  const root = repoRoot ? realpathSync(repoRoot) : realpathSync(opts.cwd);

  // 1. .env
  const envFile = path.join(opts.cwd, ".env");
  if (existsSync(envFile)) {
    if (repoRoot) {
      if (git("ls-files", ".env")) results.push(fail(".env is tracked by git", "git rm --cached .env, then add .env to .gitignore"));
      else if (git("check-ignore", "-q", ".env") === null) results.push(fail(".env is not in .gitignore", "add a line: .env"));
      else results.push(ok(".env exists and git ignores it"));
    } else {
      results.push(warn(".env ignore status could not be verified - make sure it is never committed"));
    }
    if (readFileSync(envFile, "utf8").includes("PRIVATE KEY")) {
      results.push(fail(".env contains a private key", "remove it; .env holds only the PATH to the key file"));
    }
  }

  // 2. key location and permissions
  if (existsSync(opts.keyPath)) {
    const realKey = realpathSync(opts.keyPath);
    if (realKey === root || realKey.startsWith(root + path.sep)) {
      results.push(fail("the key file is inside the repo / working folder", "move it to ~/.config/sensai/ and update GOOGLE_APPLICATION_CREDENTIALS"));
    } else results.push(ok("key file exists outside the repo"));

    if (platform === "win32") {
      results.push(warn("file permissions are not checked on Windows - restrict the key file with icacls"));
    } else if ((statSync(realKey).mode & 0o077) !== 0) {
      results.push(fail("the key file can be read by other users", `chmod 600 "${opts.keyPath}"`));
    } else results.push(ok("key file is readable only by you (600)"));
  }

  // 3. nothing leaked in git
  if (repoRoot) {
    const tracked = git("ls-files", "--full-name", "-z")?.split("\0").filter((f) => f.endsWith(".json"));
    const leaked = tracked?.filter((f) => {
      try {
        const realFile = realpathSync(path.join(root, f));
        const rel = path.relative(root, realFile);
        if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || !statSync(realFile).isFile()) return false;
        return readFileSync(realFile, "utf8").includes("PRIVATE KEY");
      } catch {
        return false;
      }
    });
    if (!leaked) results.push(warn("could not list tracked files - skipped the tracked-files check"));
    else if (leaked.length) results.push(fail(`private key in tracked files: ${leaked.join(", ")}`, "remove the file from git, delete that key in Google Cloud and create a new one"));
    else results.push(ok("no private key in tracked files"));

    const history = git("log", "--all", "--oneline", "--no-ext-diff", "--no-textconv", "-SPRIVATE KEY");
    if (history === null) results.push(warn("could not read git history - skipped the history check"));
    else if (history) results.push(fail("a private key was committed in the past", "delete that key in Google Cloud and create a new one (removing the commit is not enough)"));
    else results.push(ok("no private key in git history"));
  } else {
    results.push(warn(executable ? "could not find a git repo - skipped the tracked-files and history checks" : "Git for Windows not found in Program Files - skipped the Git safety checks"));
  }
  return results;
}
