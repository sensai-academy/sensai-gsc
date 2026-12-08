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

/** Merges `fields` over the existing file (existing fields are kept). A field set to `undefined` is removed. */
export function mergeMeta(file: string, fields: Meta): Meta {
  const merged: Meta = { ...readMeta(file), ...fields };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  writeFileAtomic(file, JSON.stringify(merged, null, 2) + "\n");
  return merged;
}
