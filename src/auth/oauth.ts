import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { UserError } from "../errors.js";
import { withFetchTimeout } from "../fetch-timeout.js";
import { SCOPE } from "../scope.js";
import type { OAuthClient } from "./client.js";
import type { FetchFn } from "./service-account.js";
import type { StoredToken } from "./token-store.js";

export const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

/** Port used for the redirect URI in --no-browser mode. Nothing listens on it; the page is meant to fail to load. */
export const HEADLESS_PORT = 8085;

export function makePkce(): { verifier: string; challenge: string } {
  // 64 random bytes -> 86 base64url characters (allowed range is 43-128).
  const verifier = randomBytes(64).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function buildAuthUrl(p: { clientId: string; redirectUri: string; challenge: string; state: string }): string {
  const u = new URL(AUTH_URL);
  u.searchParams.set("client_id", p.clientId);
  u.searchParams.set("redirect_uri", p.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", SCOPE);
  u.searchParams.set("code_challenge", p.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("state", p.state);
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  return u.toString();
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function postForm(fetchFn: FetchFn, url: string, form: Record<string, string>): Promise<{ ok: boolean; status: number; body: TokenResponse }> {
  return withFetchTimeout(async (signal) => {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form),
      signal,
    });
    const body = (await res.json().catch(() => ({}))) as TokenResponse;
    return { ok: res.ok, status: res.status, body };
  });
}

export async function exchangeCode(p: {
  client: OAuthClient;
  code: string;
  verifier: string;
  redirectUri: string;
  fetchFn?: FetchFn;
}): Promise<{ refreshToken: string; accessToken: string; scope: string }> {
  const form: Record<string, string> = {
    client_id: p.client.clientId,
    code: p.code,
    code_verifier: p.verifier,
    grant_type: "authorization_code",
    redirect_uri: p.redirectUri,
  };
  if (p.client.clientSecret) form.client_secret = p.client.clientSecret;
  const { ok, status, body } = await postForm(p.fetchFn ?? fetch, TOKEN_URL, form);
  if (!ok || !body.access_token) {
    throw new UserError(
      `Google did not accept the login (${`${body.error || status} ${body.error_description || ""}`.trim()})`,
      "run `sensai-gsc auth login` again; if it keeps failing, check the OAuth client (type 'Desktop app')",
    );
  }
  if (!body.refresh_token) {
    throw new UserError(
      "Google returned no refresh token",
      "remove this app at https://myaccount.google.com/permissions and run `sensai-gsc auth login` again",
    );
  }
  return { refreshToken: body.refresh_token, accessToken: body.access_token, scope: body.scope ?? SCOPE };
}

export async function refreshAccessToken(p: {
  clientId: string;
  clientSecret?: string | undefined;
  refreshToken: string;
  fetchFn?: FetchFn;
  nowMs?: number;
}): Promise<{ accessToken: string; expiresAt: number }> {
  const form: Record<string, string> = {
    client_id: p.clientId,
    grant_type: "refresh_token",
    refresh_token: p.refreshToken,
  };
  if (p.clientSecret) form.client_secret = p.clientSecret;
  const { ok, status, body } = await postForm(p.fetchFn ?? fetch, TOKEN_URL, form);
  if (!ok || !body.access_token) {
    const reason = `${body.error || status} ${body.error_description || ""}`.trim();
    throw new UserError(
      `Google refused the saved login (${reason})`,
      body.error === "invalid_grant" ? "the login expired or was revoked - run `sensai-gsc auth login` again" : "run `sensai-gsc auth login` again",
    );
  }
  return { accessToken: body.access_token, expiresAt: (p.nowMs ?? Date.now()) + (body.expires_in ?? 3600) * 1000 };
}

export async function revokeToken(token: string, fetchFn: FetchFn = fetch): Promise<boolean> {
  try {
    const res = await withFetchTimeout((signal) => fetchFn(REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      signal,
    }));
    return res.ok;
  } catch {
    return false;
  }
}

/** Accepts the full redirected URL (or a bare authorization code) pasted by the user. */
export function parseRedirect(input: string, expectedState: string): string {
  const text = input.trim();
  if (!text) throw new UserError("nothing was pasted", "paste the full address of the page that failed to load");
  if (!/[?&]/.test(text) && !text.includes("://")) return text; // bare code
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    throw new UserError("that is not a valid address", "paste the full address from the browser, starting with http://127.0.0.1");
  }
  const err = u.searchParams.get("error");
  if (err) throw new UserError(`Google reported: ${err.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ").slice(0, 100)}`, "run `sensai-gsc auth login` again and approve the access");
  const code = u.searchParams.get("code");
  if (!code) throw new UserError("the address has no code", "paste the address of the page AFTER you approved access");
  if (u.searchParams.get("state") !== expectedState) {
    throw new UserError("the state does not match this login attempt", "run `sensai-gsc auth login --no-browser` again and use the new link");
  }
  return code;
}

export interface LoginResult {
  token: StoredToken;
}

function toStored(client: OAuthClient, refreshToken: string, scope: string): StoredToken {
  const t: StoredToken = {
    type: "authorized_user",
    client_id: client.clientId,
    refresh_token: refreshToken,
    scope,
    created_at: new Date().toISOString(),
  };
  if (client.clientSecret) t.client_secret = client.clientSecret;
  return t;
}

const PAGE = (msg: string): string =>
  `<!doctype html><meta charset="utf-8"><title>sensai-gsc</title><body style="font-family:system-ui;max-width:32rem;margin:4rem auto"><h2>${msg}</h2><p>You can close this tab and go back to the terminal.</p></body>`;

/** Loopback flow: listen on 127.0.0.1 (random port), open the browser, wait for the redirect. */
export async function loginWithBrowser(p: {
  client: OAuthClient;
  fetchFn?: FetchFn;
  openUrl: (url: string) => void | Promise<void>;
  log: (line: string) => void;
  timeoutMs?: number;
}): Promise<LoginResult> {
  const { verifier, challenge } = makePkce();
  const state = randomBytes(16).toString("base64url");

  let server!: Server;
  const redirected = new Promise<string>((resolve, reject) => {
    server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname !== "/") {
        res.writeHead(404).end();
        return;
      }
      // A request with the wrong state is a stray or forged local request: refuse it and keep waiting.
      if (u.searchParams.get("state") !== state) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" }).end(PAGE("Unexpected request"));
        return;
      }
      try {
        const code = parseRedirect(`http://127.0.0.1${req.url}`, state);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(PAGE("Login complete"));
        resolve(code);
      } catch (e) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" }).end(PAGE("Login failed"));
        reject(e);
      }
    });
    server.once("error", reject);
  });
  redirected.catch(() => {}); // the rejection is consumed by the race below; avoid an unhandled-rejection window
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const redirectUri = `http://127.0.0.1:${port}`;
  const url = buildAuthUrl({ clientId: p.client.clientId, redirectUri, challenge, state });

  let timer: NodeJS.Timeout | undefined;
  try {
    p.log("Opening your browser to sign in with Google (read-only Search Console access).");
    p.log(`If it does not open, use this link:\n${url}\n`);
    await p.openUrl(url);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new UserError("timed out waiting for the browser login", "run `sensai-gsc auth login` again, or use --no-browser")), p.timeoutMs ?? 5 * 60_000);
    });
    const code = await Promise.race([redirected, timeout]);
    const t = await exchangeCode({ client: p.client, code, verifier, redirectUri, ...(p.fetchFn ? { fetchFn: p.fetchFn } : {}) });
    return { token: toStored(p.client, t.refreshToken, t.scope) };
  } finally {
    if (timer) clearTimeout(timer);
    server.close();
    server.closeAllConnections?.();
  }
}

/** Headless flow: print the link, the user pastes back the redirected URL. */
export async function loginHeadless(p: {
  client: OAuthClient;
  fetchFn?: FetchFn;
  readLine: (prompt: string) => Promise<string>;
  log: (line: string) => void;
}): Promise<LoginResult> {
  const { verifier, challenge } = makePkce();
  const state = randomBytes(16).toString("base64url");
  const redirectUri = `http://127.0.0.1:${HEADLESS_PORT}`;
  const url = buildAuthUrl({ clientId: p.client.clientId, redirectUri, challenge, state });
  p.log("1. Open this link in a browser on any machine and approve read-only access:\n");
  p.log(url + "\n");
  p.log("2. The browser will then show a page that fails to load (http://127.0.0.1:8085/...). That is expected.");
  p.log("   Copy the FULL address from the address bar and paste it only into this terminal.\n");
  const pasted = await p.readLine("Pasted address: ");
  const code = parseRedirect(pasted, state);
  const t = await exchangeCode({ client: p.client, code, verifier, redirectUri, ...(p.fetchFn ? { fetchFn: p.fetchFn } : {}) });
  return { token: toStored(p.client, t.refreshToken, t.scope) };
}
