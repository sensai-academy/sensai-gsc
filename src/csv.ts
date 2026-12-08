import { lstatSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { UserError } from "./errors.js";

export type Cell = string | number;

/**
 * RFC 4180 escaping. With `guard` (default), text cells that start with = + - @ TAB or CR get a leading
 * apostrophe so spreadsheets do not run them as formulas (anyone can search for "=HYPERLINK(...)").
 * Numbers are never touched.
 */
export function csvCell(value: Cell, guard = true): string {
  let s = typeof value === "number" ? String(value) : value;
  if (guard && typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns: string[], rows: Cell[][], guard = true): string {
  const lines = [columns.join(",")];
  for (const r of rows) lines.push(r.map((c) => csvCell(c, guard)).join(","));
  return lines.join("\n") + "\n";
}

/** UTF-8, no BOM, atomic. Refuses to write if the target is an existing symlink. */
export function writeFileAtomic(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    if (lstatSync(file).isSymbolicLink()) {
      throw new UserError(`refusing to write through a symlink: ${file}`, "remove the symlink or choose another --out folder");
    }
  } catch (e) {
    if (e instanceof UserError) throw e; // lstat failing means the file does not exist yet
  }
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, file);
}
