import { readFileSync } from "node:fs";
import { UserError } from "../errors.js";
import { DEFAULT_CLIENT } from "./default-client.js";

type Env = Record<string, string | undefined>;

export interface OAuthClient {
  clientId: string;
  clientSecret?: string;
  source: "file" | "env" | "bundled";
}

/** Reads a Google OAuth client JSON. Only the "Desktop app" shape (`installed`) is accepted. */
export function readClientFile(file: string): OAuthClient {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    throw new UserError(`cannot read the client file: ${file}`, "download the OAuth client JSON again (Google Cloud -> APIs & Services -> Credentials)");
  }
  if (json.web) {
    throw new UserError(
      "this OAuth client is a 'Web application' client",
      "create a client of type 'Desktop app' (Credentials -> Create credentials -> OAuth client ID -> Desktop app) and download its JSON",
    );
  }
  const installed = json.installed as { client_id?: string; client_secret?: string } | undefined;
  if (!installed?.client_id) {
    throw new UserError(
      "this file is not a Google 'Desktop app' OAuth client JSON",
      "it should contain an \"installed\" object with client_id and client_secret (service account keys are used through GOOGLE_APPLICATION_CREDENTIALS instead)",
    );
  }
  const client: OAuthClient = { clientId: installed.client_id, source: "file" };
  if (installed.client_secret) client.clientSecret = installed.client_secret;
  return client;
}

/** Order: --client-secret file, then env, then the bundled SensAI client. */
export function resolveOAuthClient(opts: { clientSecretPath?: string | undefined; env?: Env }): OAuthClient {
  const env = opts.env ?? process.env;
  if (opts.clientSecretPath) return readClientFile(opts.clientSecretPath);
  if (env.SENSAI_GSC_CLIENT_ID) {
    const client: OAuthClient = { clientId: env.SENSAI_GSC_CLIENT_ID, source: "env" };
    if (env.SENSAI_GSC_CLIENT_SECRET) client.clientSecret = env.SENSAI_GSC_CLIENT_SECRET;
    return client;
  }
  if (DEFAULT_CLIENT.clientId) {
    const client: OAuthClient = { clientId: DEFAULT_CLIENT.clientId, source: "bundled" };
    if (DEFAULT_CLIENT.clientSecret) client.clientSecret = DEFAULT_CLIENT.clientSecret;
    return client;
  }
  throw new UserError(
    "no OAuth client is configured (this build has no bundled SensAI client)",
    "pass --client-secret <full path to a Google Desktop-client JSON>, or set SENSAI_GSC_CLIENT_ID and SENSAI_GSC_CLIENT_SECRET",
  );
}
