import { closeSync, lstatSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { UserError } from "./errors.js";
import { assertNotSymlink } from "./paths.js";

export type Cell = string | number;

/**
 * Comma-delimited CSV, also quoting semicolons and tabs for spreadsheet locales that use them.
 * Guard formula-like text at the beginning of a cell or after a possible separator. Numbers are untouched.
 */
export function csvCell(value: Cell, guard = true): string {
  let s = typeof value === "number" ? String(value) : value;
  if (guard && typeof value === "string" && /(?:^|[;,\t])\s*[=+\-@＝＋－＠\t\r\n]/u.test(s)) s = "'" + s;
  return /[",;\t\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvRows(rows: Cell[][], guard = true): string {
  return rows.length ? rows.map((r) => r.map((c) => csvCell(c, guard)).join(",")).join("\n") + "\n" : "";
}

export function toCsv(columns: string[], rows: Cell[][], guard = true): string {
  return columns.join(",") + "\n" + csvRows(rows, guard);
}

/** Write paged CSV without holding every page in memory or replacing an existing file on API failure. */
export async function writePagedCsv(file: string, columns: string[], chunks: AsyncIterable<string>, beforeRename: () => void): Promise<void> {
  mkdirSync(path.dirname(file), { recursive: true });
  assertNotSymlink(file);
  const tmp = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  const fd = openSync(tmp, "wx");
  try {
    try {
      writeFileSync(fd, columns.join(",") + "\n");
      for await (const chunk of chunks) writeFileSync(fd, chunk);
    } finally {
      closeSync(fd);
    }
    beforeRename();
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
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
