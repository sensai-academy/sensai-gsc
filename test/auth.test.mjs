import test from "node:test";
import assert from "node:assert/strict";
import { createVerify } from "node:crypto";
import { statSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { buildAuthUrl, exchangeCode, loginHeadless, loginWithBrowser, makePkce, parseRedirect, refreshAccessToken, revokeToken } from "../dist/auth/oauth.js";
import { getServiceAccountToken, loadServiceAccountKey } from "../dist/auth/service-account.js";
import { resolveCredentials } from "../dist/auth/credentials.js";
import { resolveOAuthClient, readClientFile } from "../dist/auth/client.js";
import { deleteToken, readToken, writeToken } from "../dist/auth/token-store.js";
import { DEFAULT_CLIENT } from "../dist/auth/default-client.js";
import { SCOPE } from "../dist/scope.js";
import { UserError } from "../dist/errors.js";
import { formOf, json, mockFetch, tmp, writeServiceAccountKey } from "./helpers.mjs";

// Fake credentials, built at runtime so secret scanners do not mistake test data for real values.
const fake = (label) => ["fake", label, "not-a-secret"].join("-");
const FAKE_SECRET = fake("client");
const FILE_SECRET = fake("file-client");
const ENV_SECRET = fake("env-client");
const RT_BROWSER = fake("refresh-browser");
const RT_HEADLESS = fake("refresh-headless");
const OAUTH_AT = fake("oauth-access");
const client = { clientId: "cid.apps.googleusercontent.com", clientSecret: FAKE_SECRET, source: "env" };

test("the only scope is webmasters.readonly", () => {
  assert.equal(SCOPE, "https://www.googleapis.com/auth/webmasters.readonly");
});

test("PKCE: verifier length and S256 challenge", () => {
  const { verifier, challenge } = makePkce();
  assert.ok(verifier.length >= 43 && verifier.length <= 128);
  assert.match(verifier, /^[A-Za-z0-9\-._~]+$/);
  assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
});

test("auth URL carries loopback redirect, PKCE, offline access, consent and only the read-only scope", () => {
  const u = new URL(buildAuthUrl({ clientId: "cid", redirectUri: "http://127.0.0.1:5555", challenge: "ch", state: "st" }));
  const q = u.searchParams;
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(q.get("scope"), SCOPE);
  assert.equal(q.get("redirect_uri"), "http://127.0.0.1:5555");
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.equal(q.get("access_type"), "offline");
  assert.equal(q.get("prompt"), "consent");
  assert.equal(q.get("response_type"), "code");
});

test("token exchange sends code, verifier, redirect_uri and client; returns the refresh token", async () => {
  const f = mockFetch(() => json({ access_token: "AT", refresh_token: "RT", scope: SCOPE, expires_in: 3599 }));
  const r = await exchangeCode({ client, code: "CODE", verifier: "VER", redirectUri: "http://127.0.0.1:1", fetchFn: f });
  assert.equal(r.refreshToken, "RT");
  const form = formOf(f.calls[0]);
  assert.equal(f.calls[0].url, "https://oauth2.googleapis.com/token");
  assert.ok(f.calls[0].signal instanceof AbortSignal);
  assert.deepEqual(form, { client_id: client.clientId, client_secret: FAKE_SECRET, code: "CODE", code_verifier: "VER", grant_type: "authorization_code", redirect_uri: "http://127.0.0.1:1" });
});

test("token exchange: missing refresh token and Google errors are explained", async () => {
  await assert.rejects(exchangeCode({ client, code: "c", verifier: "v", redirectUri: "r", fetchFn: mockFetch(() => json({ access_token: "AT" })) }), /no refresh token/);
  await assert.rejects(exchangeCode({ client, code: "c", verifier: "v", redirectUri: "r", fetchFn: mockFetch(() => json({ error: "invalid_grant", error_description: "Bad code" }, 400)) }), /invalid_grant Bad code/);
});

test("refresh: posts refresh_token grant, caches nothing itself, maps invalid_grant to a login hint", async () => {
  const f = mockFetch(() => json({ access_token: "AT2", expires_in: 3600 }));
  const r = await refreshAccessToken({ clientId: "cid", clientSecret: FAKE_SECRET, refreshToken: "RT", fetchFn: f, nowMs: 1000 });
  assert.equal(r.accessToken, "AT2");
  assert.equal(r.expiresAt, 1000 + 3600_000);
  assert.ok(f.calls[0].signal instanceof AbortSignal);
  assert.deepEqual(formOf(f.calls[0]), { client_id: "cid", client_secret: FAKE_SECRET, grant_type: "refresh_token", refresh_token: "RT" });
  await assert.rejects(refreshAccessToken({ clientId: "c", refreshToken: "r", fetchFn: mockFetch(() => json({ error: "invalid_grant" }, 400)) }), (e) => e instanceof UserError && /auth login/.test(e.fix));
});

test("revoke posts the token and reports success or failure without throwing", async () => {
  const ok = mockFetch(() => json({}));
  assert.equal(await revokeToken("RT", ok), true);
  assert.equal(ok.calls[0].url, "https://oauth2.googleapis.com/revoke");
  assert.ok(ok.calls[0].signal instanceof AbortSignal);
  assert.equal(formOf(ok.calls[0]).token, "RT");
  assert.equal(await revokeToken("RT", mockFetch(() => json({}, 400))), false);
  assert.equal(await revokeToken("RT", async () => { throw new Error("offline"); }), false);
});

test("parseRedirect: full URL, bare code, wrong state, error param", () => {
  assert.equal(parseRedirect("http://127.0.0.1:8085/?state=S&code=4%2Fabc&scope=x", "S"), "4/abc");
  assert.equal(parseRedirect("  4/rawcode ", "S"), "4/rawcode");
  assert.throws(() => parseRedirect("http://127.0.0.1:8085/?state=OTHER&code=c", "S"), /state does not match/);
  assert.throws(() => parseRedirect("http://127.0.0.1:8085/?error=access_denied&state=S", "S"), /access_denied/);
  assert.throws(() => parseRedirect("http://127.0.0.1:8085/?error=access%0D%0Adenied&state=S", "S"), /access  denied/);
  assert.throws(() => parseRedirect("http://127.0.0.1:8085/?state=S", "S"), /no code/);
});

test("browser login: loopback server on 127.0.0.1 receives the redirect and exchanges the code (mocked Google)", async () => {
  const f = mockFetch(() => json({ access_token: "AT", refresh_token: RT_BROWSER, scope: SCOPE }));
  let authUrl;
  const result = await loginWithBrowser({
    client,
    fetchFn: f,
    log: () => {},
    openUrl: async (url) => {
      authUrl = new URL(url);
      const redirect = new URL(authUrl.searchParams.get("redirect_uri"));
      assert.equal(redirect.hostname, "127.0.0.1");
      assert.ok(Number(redirect.port) > 0);
      // play the browser: Google redirects back with code + state
      const res = await fetch(`${redirect.origin}/?code=THE_CODE&state=${authUrl.searchParams.get("state")}`);
      assert.equal(res.status, 200);
    },
  });
  assert.equal(result.token.refresh_token, RT_BROWSER);
  assert.equal(result.token.type, "authorized_user");
  const form = formOf(f.calls[0]);
  assert.equal(form.code, "THE_CODE");
  assert.equal(form.redirect_uri, authUrl.searchParams.get("redirect_uri"));
  // the verifier sent matches the challenge in the URL
  const { createHash } = await import("node:crypto");
  assert.equal(createHash("sha256").update(form.code_verifier).digest("base64url"), authUrl.searchParams.get("code_challenge"));
});

test("browser login ignores a forged redirect (wrong state), then completes with the real one", async () => {
  const f = mockFetch(() => json({ access_token: "AT", refresh_token: "RT-ok" }));
  let forgedStatus;
  const r = await loginWithBrowser({
    client, fetchFn: f, log: () => {},
    openUrl: async (url) => {
      const u = new URL(url);
      const origin = new URL(u.searchParams.get("redirect_uri")).origin;
      forgedStatus = (await fetch(`${origin}/?code=evil&state=forged`)).status;
      assert.equal(f.calls.length, 0, "no token request for a forged state");
      await fetch(`${origin}/?code=good&state=${u.searchParams.get("state")}`);
    },
  });
  assert.equal(forgedStatus, 400);
  assert.equal(r.token.refresh_token, "RT-ok");
  assert.equal(formOf(f.calls[0]).code, "good");
});

test("browser login fails clearly when the user denies access", async () => {
  await assert.rejects(
    loginWithBrowser({
      client, fetchFn: mockFetch(() => json({})), log: () => {},
      openUrl: async (url) => {
        const u = new URL(url);
        await fetch(`${new URL(u.searchParams.get("redirect_uri")).origin}/?error=access_denied&state=${u.searchParams.get("state")}`);
      },
    }),
    /access_denied/,
  );
});

test("headless login: user pastes the redirected URL", async () => {
  const f = mockFetch(() => json({ access_token: "AT", refresh_token: RT_HEADLESS }));
  let printed = "";
  const r = await loginHeadless({
    client, fetchFn: f,
    log: (l) => { printed += l + "\n"; },
    readLine: async () => {
      const state = new URL(printed.match(/https:\/\/accounts\.google\.com\S+/)[0]).searchParams.get("state");
      return `http://127.0.0.1:8085/?state=${state}&code=PASTED&scope=x`;
    },
  });
  assert.equal(r.token.refresh_token, RT_HEADLESS);
  assert.equal(formOf(f.calls[0]).code, "PASTED");
  assert.equal(formOf(f.calls[0]).redirect_uri, "http://127.0.0.1:8085");
});

test("service account: JWT is RS256-signed, has the read-only scope and is exchanged for a token", async () => {
  const dir = tmp();
  const { file, key } = writeServiceAccountKey(dir);
  const f = mockFetch(() => json({ access_token: "SA-AT", expires_in: 3600 }));
  const loaded = loadServiceAccountKey(file);
  const t = await getServiceAccountToken(loaded.key, f, 1_700_000_000_000);
  assert.equal(t.accessToken, "SA-AT");
  assert.ok(f.calls[0].signal instanceof AbortSignal);
  const form = formOf(f.calls[0]);
  assert.equal(form.grant_type, "urn:ietf:params:oauth:grant-type:jwt-bearer");
  const [h, c, s] = form.assertion.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { alg: "RS256", typ: "JWT" });
  const claims = JSON.parse(Buffer.from(c, "base64url"));
  assert.equal(claims.iss, key.client_email);
  assert.equal(claims.scope, SCOPE);
  assert.equal(claims.aud, key.token_uri);
  assert.equal(claims.exp - claims.iat, 3600);
  const { createPublicKey } = await import("node:crypto");
  const ok = createVerify("RSA-SHA256").update(`${h}.${c}`).verify(createPublicKey(key.private_key), Buffer.from(s, "base64url"));
  assert.ok(ok, "signature verifies");
});

test("service account: refusals are explained (Google error, wrong key type, bad paths)", async () => {
  const dir = tmp();
  const { file } = writeServiceAccountKey(dir);
  const { key } = loadServiceAccountKey(file);
  await assert.rejects(getServiceAccountToken(key, mockFetch(() => json({ error: "invalid_grant", error_description: "Invalid JWT" }, 400))), /Google refused the key \(invalid_grant Invalid JWT\)/);
  const oauthFile = path.join(dir, "client_secret.json");
  writeFileSync(oauthFile, JSON.stringify({ installed: { client_id: "x" } }));
  assert.throws(() => loadServiceAccountKey(oauthFile), /not a service account key/);
  assert.throws(() => loadServiceAccountKey("~/k.json"), /full path/);
  assert.throws(() => loadServiceAccountKey("rel/k.json"), /full path/);
  assert.throws(() => loadServiceAccountKey(path.join(dir, "missing.json")), /not found/);
});

test("credentials: service account wins over a saved token; token mode refreshes and caches", async () => {
  const dir = tmp();
  const { file } = writeServiceAccountKey(dir);
  const tokenFile = path.join(dir, "cfg", "gsc-token.json");
  writeToken(tokenFile, { type: "authorized_user", client_id: "cid", client_secret: FAKE_SECRET, refresh_token: "RT", scope: SCOPE, created_at: "2026-12-01T00:00:00Z" });

  const f = mockFetch((call) => (formOf(call).grant_type === "refresh_token" ? json({ access_token: OAUTH_AT, expires_in: 3600 }) : json({ access_token: "SA-AT", expires_in: 3600 })));
  const sa = resolveCredentials({ env: { GOOGLE_APPLICATION_CREDENTIALS: file }, fetchFn: f, tokenPath: tokenFile });
  assert.equal(sa.mode, "service_account");
  assert.equal(await sa.getAccessToken(), "SA-AT");
  await sa.getAccessToken();
  assert.equal(f.calls.length, 1, "access token cached");

  const f2 = mockFetch(() => json({ access_token: OAUTH_AT, expires_in: 3600 }));
  const oa = resolveCredentials({ env: {}, fetchFn: f2, tokenPath: tokenFile });
  assert.equal(oa.mode, "oauth");
  assert.equal(await oa.getAccessToken(), OAUTH_AT);
  await oa.getAccessToken();
  assert.equal(f2.calls.length, 1);
  assert.doesNotMatch(JSON.stringify(oa), new RegExp(`RT|${OAUTH_AT}`));
});

test("credentials: no login gives a clear next step; ~ path rejected", () => {
  const dir = tmp();
  assert.throws(() => resolveCredentials({ env: {}, tokenPath: path.join(dir, "none.json") }), (e) => /auth login/.test(e.fix));
  assert.throws(() => resolveCredentials({ env: { GOOGLE_APPLICATION_CREDENTIALS: "~/key.json" } }), /full path/);
});

test("token store: mode 600, atomic replace, delete", { skip: process.platform === "win32" }, () => {
  const dir = tmp();
  const file = path.join(dir, "sensai", "gsc-token.json");
  writeToken(file, { type: "authorized_user", client_id: "c", refresh_token: "r", scope: SCOPE, created_at: "x" });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readToken(file).refresh_token, "r");
  assert.equal(deleteToken(file), true);
  assert.equal(existsSync(file), false);
  assert.equal(readToken(file), null);
});

test("OAuth client resolution: file, env, then the bundled client", () => {
  const dir = tmp();
  const f = path.join(dir, "client.json");
  writeFileSync(f, JSON.stringify({ installed: { client_id: "file-id", client_secret: FILE_SECRET } }));
  assert.deepEqual(resolveOAuthClient({ clientSecretPath: f, env: { SENSAI_GSC_CLIENT_ID: "env-id" } }), { clientId: "file-id", clientSecret: FILE_SECRET, source: "file" });
  assert.deepEqual(resolveOAuthClient({ env: { SENSAI_GSC_CLIENT_ID: "env-id", SENSAI_GSC_CLIENT_SECRET: ENV_SECRET } }), { clientId: "env-id", clientSecret: ENV_SECRET, source: "env" });
  const bundled = resolveOAuthClient({ env: {} });
  assert.equal(bundled.source, "bundled");
  assert.equal(Boolean(bundled.clientId) && bundled.clientId === DEFAULT_CLIENT.clientId, true, "uses the bundled client ID");
  assert.equal(Boolean(bundled.clientSecret) && bundled.clientSecret === DEFAULT_CLIENT.clientSecret, true, "uses the bundled client secret");
  const web = path.join(dir, "web.json");
  writeFileSync(web, JSON.stringify({ web: { client_id: "w" } }));
  assert.throws(() => readClientFile(web), /Web application/);
});
