import { existsSync } from "node:fs";
import { UserError } from "../errors.js";
import { tokenPath as defaultTokenPath } from "../paths.js";
import { SCOPE } from "../scope.js";
import { refreshAccessToken } from "./oauth.js";
import { getServiceAccountToken, loadServiceAccountKey, type FetchFn } from "./service-account.js";
import { readToken } from "./token-store.js";

type Env = Record<string, string | undefined>;

export interface Credentials {
  mode: "oauth" | "service_account";
  /** Human readable, never contains secrets. */
  label: string;
  /** Meta value for `auth`. */
  authId: "oauth" | "service_account";
  keyPath?: string;
  serviceAccountEmail?: string;
  getAccessToken(): Promise<string>;
}

export interface ResolveOptions {
  env?: Env;
  fetchFn?: FetchFn;
  tokenPath?: string;
  now?: () => number;
}

/** Local configuration only: no Google request, paths, account email or credential contents. */
export function authStatus(env: Env, file: string = defaultTokenPath(env)) {
  const tokenFilePresent = existsSync(file);
  const key = env.GOOGLE_APPLICATION_CREDENTIALS;
  if (key) {
    return { signedIn: existsSync(key), mode: "service_account", tokenFilePresent, scopes: [SCOPE], verified: false };
  }
  const stored = readToken(file);
  return {
    signedIn: Boolean(stored), mode: stored ? "oauth" : "none", tokenFilePresent,
    scopes: typeof stored?.scope === "string" && stored.scope.split(/\s+/).includes(SCOPE) ? [SCOPE] : [],
    verified: false,
  };
}

/**
 * One resolver for both modes. A service account (GOOGLE_APPLICATION_CREDENTIALS) wins over a saved login.
 */
export function resolveCredentials(opts: ResolveOptions = {}): Credentials {
  const env = opts.env ?? process.env;
  const fetchFn = opts.fetchFn ?? fetch;
  const now = opts.now ?? Date.now;

  const keyPath = env.GOOGLE_APPLICATION_CREDENTIALS;
  if (keyPath) {
    const { key, realPath } = loadServiceAccountKey(keyPath);
    let cached: { token: string; expiresAt: number } | undefined;
    return {
      mode: "service_account",
      authId: "service_account",
      label: `service account ${key.client_email}`,
      keyPath: realPath,
      serviceAccountEmail: key.client_email,
      async getAccessToken() {
        if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
        const t = await getServiceAccountToken(key, fetchFn, now());
        cached = { token: t.accessToken, expiresAt: t.expiresAt };
        return t.accessToken;
      },
    };
  }

  const file = opts.tokenPath ?? defaultTokenPath(env);
  const stored = readToken(file);
  if (!stored) {
    throw new UserError(
      "not signed in: no saved login and GOOGLE_APPLICATION_CREDENTIALS is not set",
      "run `npx @sensaiio/gsc auth login` (or set GOOGLE_APPLICATION_CREDENTIALS to the full path of a service account key)",
    );
  }
  let cached: { token: string; expiresAt: number } | undefined;
  return {
    mode: "oauth",
    authId: "oauth",
    label: "OAuth login (saved refresh token)",
    async getAccessToken() {
      if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
      const t = await refreshAccessToken({
        clientId: stored.client_id,
        clientSecret: stored.client_secret,
        refreshToken: stored.refresh_token,
        fetchFn,
        nowMs: now(),
      });
      cached = { token: t.accessToken, expiresAt: t.expiresAt };
      return t.accessToken;
    },
  };
}
