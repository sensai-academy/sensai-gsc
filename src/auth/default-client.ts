/**
 * Bundled SensAI GSC OAuth client (Google "Desktop app" client, project sensai-gsc).
 *
 * Google treats a Desktop client secret as non-confidential: it identifies the app and does not
 * authenticate a user. Users can still bring their own client with SENSAI_GSC_CLIENT_ID /
 * SENSAI_GSC_CLIENT_SECRET or --client-secret <path>. Never add any other secret to this repository.
 */
export const DEFAULT_CLIENT: { clientId: string; clientSecret: string } = {
  clientId: "387994753135-aggmq3hlnp8efmhfslucqasa6g9cvsvm.apps.googleusercontent.com",
  clientSecret: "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",
};
