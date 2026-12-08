import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

export interface StoredToken {
  type: "authorized_user";
  client_id: string;
  client_secret?: string;
  refresh_token: string;
  scope: string;
  created_at: string;
}

export function readToken(file: string): StoredToken | null {
  if (!existsSync(file)) return null;
  try {
    const t = JSON.parse(readFileSync(file, "utf8")) as Partial<StoredToken>;
    if (t.type === "authorized_user" && t.client_id && t.refresh_token) return t as StoredToken;
  } catch {
    /* fall through */
  }
  return null;
}

/** Atomic write (temp file + rename), mode 600 on POSIX. */
export function writeToken(file: string, token: StoredToken): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.gsc-token.${randomBytes(6).toString("hex")}.tmp`);
  writeFileSync(tmp, JSON.stringify(token, null, 2) + "\n", { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  if (process.platform !== "win32") chmodSync(file, 0o600);
}

export function deleteToken(file: string): boolean {
  if (!existsSync(file)) return false;
  rmSync(file);
  return true;
}
