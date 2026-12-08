import { createSign } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { UserError } from "../errors.js";
import { withFetchTimeout } from "../fetch-timeout.js";
import { assertFullPath } from "../paths.js";
import { SCOPE } from "../scope.js";

export type FetchFn = typeof fetch;

export interface ServiceAccountKey {
  type: "service_account";
  client_email: string;
  private_key: string;
  token_uri: string;
}

const b64url = (input: string | Buffer): string => Buffer.from(input).toString("base64url");

export function loadServiceAccountKey(keyPath: string): { key: ServiceAccountKey; realPath: string } {
  assertFullPath(keyPath, "GOOGLE_APPLICATION_CREDENTIALS");
  if (!existsSync(keyPath)) {
    throw new UserError(`key file not found: ${keyPath}`, "check the path, or move the downloaded JSON there");
  }
  const realPath = realpathSync(keyPath);
  let key: Partial<ServiceAccountKey>;
  try {
    key = JSON.parse(readFileSync(realPath, "utf8")) as Partial<ServiceAccountKey>;
  } catch {
    throw new UserError("the key file is not valid JSON", "download the key again (Keys -> Add key -> Create new key -> JSON)");
  }
  if (key.type !== "service_account" || !key.client_email || !key.private_key || !key.token_uri) {
    throw new UserError(
      "this is not a service account key",
      "OAuth client files (client_secret_*.json) are a different thing - use `sensai-gsc auth login` for those",
    );
  }
  if (!key.token_uri.startsWith("https://")) {
    throw new UserError("the key file has a non-https token_uri", "download the key again from Google Cloud");
  }
  return { key: key as ServiceAccountKey, realPath };
}

/** JWT bearer flow (RFC 7523) with the read-only scope. */
export async function getServiceAccountToken(
  key: ServiceAccountKey,
  fetchFn: FetchFn = fetch,
  nowMs: number = Date.now(),
): Promise<{ accessToken: string; expiresAt: number }> {
  const now = Math.floor(nowMs / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({ iss: key.client_email, scope: SCOPE, aud: key.token_uri, iat: now, exp: now + 3600 }),
  );
  const signature = createSign("RSA-SHA256").update(`${header}.${claims}`).sign(key.private_key).toString("base64url");
  const { ok, status, body } = await withFetchTimeout(async (signal) => {
    const res = await fetchFn(key.token_uri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${header}.${claims}.${signature}`,
      }),
      signal,
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
    return { ok: res.ok, status: res.status, body };
  });
  if (!ok || !body.access_token) {
    throw new UserError(
      `Google refused the key (${`${body.error || status} ${body.error_description || ""}`.trim()})`,
      "the key may be deleted or disabled - create a new one; also check your computer clock",
    );
  }
  return { accessToken: body.access_token, expiresAt: nowMs + (body.expires_in ?? 3600) * 1000 };
}
