// Preloaded by the CLI regression test; no real outbound HTTP calls.
globalThis.fetch = async (input, init) => {
  let body;
  const url = String(input);
  if (init.method === "POST" && url === "https://oauth2.googleapis.com/token") {
    body = { access_token: ["fake", "access", "not-a-secret"].join("-"), expires_in: 3600 };
  } else if (init.method === "GET" && url.endsWith("/webmasters/v3/sites")) {
    body = { siteEntry: [
      { siteUrl: "sc-domain:a.com", permissionLevel: "siteRestrictedUser" },
      { siteUrl: "sc-domain:b.com", permissionLevel: "siteOwner" },
    ] };
  } else if (init.method === "POST" && url.endsWith("/sc-domain%3Aa.com/searchAnalytics/query")) {
    const dimensions = JSON.parse(init.body).dimensions;
    body = { rows: dimensions ? [{ keys: dimensions.map(() => "a.com"), clicks: 0 }] : [{ impressions: 12 }] };
  } else {
    throw new Error(`unexpected mock request: ${init.method} ${url}`);
  }
  return new Response(JSON.stringify(body));
};
