/** Installs the Agent Skills bundled in the npm package (skills/<name>/SKILL.md) into agent skill folders. */
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UserError } from "./errors.js";

export const SKILL_AGENTS = ["claude", "codex", "all"] as const;
export type SkillAgent = typeof SKILL_AGENTS[number];

export function bundledSkillsDir(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills");
}

export interface BundledSkill { name: string; description: string; dir: string }

function frontmatter(md: string, key: string): string {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md)?.[1] ?? "";
  return new RegExp(`^${key}:\\s*(.+)$`, "m").exec(head)?.[1]?.trim() ?? "";
}

export function listBundledSkills(root = bundledSkillsDir()): BundledSkill[] {
  if (!existsSync(root)) throw new UserError("The bundled skills folder is missing from this installation", "reinstall @sensaiio/gsc");
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(root, d.name, "SKILL.md")))
    .map((d) => {
      const md = readFileSync(path.join(root, d.name, "SKILL.md"), "utf8");
      return { name: frontmatter(md, "name") || d.name, description: frontmatter(md, "description"), dir: path.join(root, d.name) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Skill folders per agent: Claude Code reads .claude/skills; Codex and other Agent Skills clients read .agents/skills. */
export function skillTargets(agent: SkillAgent, project: boolean, cwd: string, home = os.homedir()): string[] {
  const base = project ? cwd : home;
  const claude = path.join(base, ".claude", "skills");
  const agents = path.join(base, ".agents", "skills");
  return agent === "claude" ? [claude] : agent === "codex" ? [agents] : [claude, agents];
}

function copyDir(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name), dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dest);
    else if (entry.isFile()) copyFileSync(src, dest);
  }
}

/** Replaces only the bundled skill folders in each target; other skills are left untouched. */
export function installSkills(targets: string[], root = bundledSkillsDir()): { skill: string; path: string; updated: boolean }[] {
  const skills = listBundledSkills(root);
  const done: { skill: string; path: string; updated: boolean }[] = [];
  for (const target of targets) {
    if (existsSync(target) && !lstatSync(target).isDirectory()) throw new UserError(`Not a directory: ${target}`, "choose another folder with --dir");
    mkdirSync(target, { recursive: true });
    for (const s of skills) {
      const dest = path.join(target, path.basename(s.dir));
      let updated = false;
      if (existsSync(dest) || isLink(dest)) {
        if (isLink(dest) || !lstatSync(dest).isDirectory()) throw new UserError(`Refusing to replace a non-folder or symlink: ${dest}`, "remove it yourself, then run the install again");
        rmSync(dest, { recursive: true, force: true });
        updated = true;
      }
      copyDir(s.dir, dest);
      done.push({ skill: s.name, path: dest, updated });
    }
  }
  return done;
}

function isLink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}
