import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export interface CheckResult {
  level: "ok" | "warn" | "fail";
  message: string;
  fix?: string;
}

const ok = (message: string): CheckResult => ({ level: "ok", message });
const warn = (message: string): CheckResult => ({ level: "warn", message });
const fail = (message: string, fix?: string): CheckResult => (fix ? { level: "fail", message, fix } : { level: "fail", message });

export function git(cwd: string, ...args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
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
  const repoRoot = git(opts.cwd, "rev-parse", "--show-toplevel");
  const root = repoRoot ? realpathSync(repoRoot) : realpathSync(opts.cwd);

  // 1. .env
  const envFile = path.join(opts.cwd, ".env");
  if (existsSync(envFile)) {
    if (repoRoot) {
      if (git(opts.cwd, "ls-files", ".env")) results.push(fail(".env is tracked by git", "git rm --cached .env, then add .env to .gitignore"));
      else if (git(opts.cwd, "check-ignore", "-q", ".env") === null) results.push(fail(".env is not in .gitignore", "add a line: .env"));
      else results.push(ok(".env exists and git ignores it"));
    } else {
      results.push(warn(".env exists but this folder is not a git repo - make sure it is never committed"));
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
    const tracked = (git(opts.cwd, "ls-files") || "").split("\n").filter((f) => f.endsWith(".json"));
    const leaked = tracked.filter((f) => {
      try {
        return readFileSync(path.join(repoRoot, f), "utf8").includes("PRIVATE KEY");
      } catch {
        return false;
      }
    });
    if (leaked.length) results.push(fail(`private key in tracked files: ${leaked.join(", ")}`, "remove the file from git, delete that key in Google Cloud and create a new one"));
    else results.push(ok("no private key in tracked files"));

    const history = git(opts.cwd, "log", "--all", "--oneline", "-SPRIVATE KEY");
    if (history) results.push(fail("a private key was committed in the past", "delete that key in Google Cloud and create a new one (removing the commit is not enough)"));
    else results.push(ok("no private key in git history"));
  } else {
    results.push(warn("not a git repo - skipped the tracked-files and history checks"));
  }
  return results;
}
