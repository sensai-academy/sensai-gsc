import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const tmp = (prefix = "gsc-test-") => mkdtempSync(path.join(os.tmpdir(), prefix));

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** handler(url, init, calls) -> Response. Records every call. */
export function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const call = { url: String(url), method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body, signal: init.signal };
    calls.push(call);
    return handler(call, calls);
  };
  fn.calls = calls;
  return fn;
}

export const formOf = (call) => Object.fromEntries(new URLSearchParams(String(call.body)));

export const exportMetaKeys = [
  "property", "permission_level", "auth", "checked_at", "mode", "date_from", "date_to", "data_state",
  "search_type", "retrieved_at", "tool", "row_limit", "total_clicks", "row_counts",
].sort();

export function writeServiceAccountKey(dir, name = "sa.json") {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const key = {
    type: "service_account",
    client_email: "reader@example-project.iam.gserviceaccount.com",
    private_key: privateKey,
    token_uri: "https://oauth2.googleapis.com/token",
  };
  const file = path.join(dir, name);
  writeFileSync(file, JSON.stringify(key));
  if (process.platform !== "win32") chmodSync(file, 0o600);
  return { file, key };
}
