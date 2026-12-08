import { readFileSync } from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./csv.js";

export type Meta = Record<string, unknown>;

export function metaPath(outDir: string): string {
  return path.join(outDir, "gsc-meta.json");
}

export function readMeta(file: string): Meta {
  try {
    const m = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return m && typeof m === "object" && !Array.isArray(m) ? (m as Meta) : {};
  } catch {
    return {};
  }
}

export function writeMeta(file: string, fields: Meta): void {
  writeFileAtomic(file, JSON.stringify(fields, null, 2) + "\n");
}
