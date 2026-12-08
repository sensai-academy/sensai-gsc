import { existsSync } from "node:fs";
import { win32 } from "node:path";

// A rooted path without a drive would still depend on the current drive.
function localAbsolute(dir: string | undefined): dir is string {
  return !!dir && /^[a-z]:[\\/]/i.test(dir);
}

export function windowsGit(env: NodeJS.ProcessEnv = process.env, exists = existsSync): string | undefined {
  for (const dir of [env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"]]) {
    if (!localAbsolute(dir)) continue;
    const git = win32.join(dir, "Git", "cmd", "git.exe");
    if (exists(git)) return git;
  }
  return undefined;
}

export function windowsBrowserCommand(url: string, root = process.env.SystemRoot): [string, string[]] | undefined {
  if (!localAbsolute(root)) return undefined;
  const system32 = win32.join(root, "System32");
  return [win32.join(system32, "rundll32.exe"), [`${win32.join(system32, "url.dll")},FileProtocolHandler`, url]];
}
