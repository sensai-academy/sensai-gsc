/**
 * PLACEHOLDER - bundled SensAI OAuth client.
 *
 * The SensAI "Desktop app" OAuth client does not exist yet. At release time, Robert registers it in
 * Google Cloud and puts its client ID and client secret here.
 *
 * Google's installed-app documentation accepts that a Desktop client secret is not confidential
 * (it identifies the app, it does not authenticate a user). Still: do NOT add any value here until
 * the release step, and never add any other secret to this repository.
 *
 * Until then the client is read from SENSAI_GSC_CLIENT_ID / SENSAI_GSC_CLIENT_SECRET
 * or from a Google Desktop-client JSON passed with `--client-secret <path>`.
 */
export const DEFAULT_CLIENT: { clientId: string; clientSecret: string } = {
  clientId: "",
  clientSecret: "",
};
