---
name: gsc-setup
description: First-time setup and troubleshooting for the sensai-gsc Google Search Console MCP server. Checks sign-in with auth_status, lists readable properties, helps pick the right property ID (sc-domain vs URL-prefix) and an optional default, and fixes common errors such as missing login, no permission, wrong property, or export approval in headless clients. Use when the user has just connected or installed the GSC MCP server, asks to check that the login or connection works, asks which property ID to use for a site, wants a quick test query, when the gsc tools fail or are missing, or when the user wants to update the server or check which version runs.
---

# GSC MCP setup and troubleshooting

One job: get the user from "installed" to "the right property answers", and fix setup errors. Uses `auth_status`, `list_properties` and `get_property` from the `gsc` MCP server (the name used in the setup docs; yours may differ). Your client may show them as `mcp__gsc__auth_status` or `gsc.auth_status`.

## Safety first

- **Never read, print, copy or list credential files**, including anything under `~/.config` (Windows: `%USERPROFILE%\.config`), token files and service-account keys. `auth_status` tells you everything you need without secrets.
- Don't run `auth login` or `auth logout` for the user. Login opens a browser and needs the user. Give them the command instead.

## Steps

1. **Is the server connected?** If no `gsc` tools are available, the MCP server isn't registered in this client, or it failed to start (check with `claude mcp get gsc`, `/mcp` or `codex mcp list`). Give the matching command, then ask the user to restart or reload the client:
   - Claude Code: `claude mcp add gsc -- npx -y @sensaiio/gsc` (native Windows: `claude mcp add --transport stdio gsc -- cmd /c npx -y @sensaiio/gsc`)
   - Codex: `codex mcp add gsc -- npx -y @sensaiio/gsc`
   - JSON clients (Claude Desktop, Cursor): `{"mcpServers":{"gsc":{"command":"npx","args":["-y","@sensaiio/gsc"]}}}`. On native Windows use `"command":"cmd","args":["/c","npx","-y","@sensaiio/gsc"]`.
   - Node.js 18 or newer must be installed (`node --version`).

2. **Is the user signed in?** `auth_status` with `{}`. This makes no Google call.
   - `signedIn: false`: ask the user to run `npx @sensaiio/gsc auth login` in their own terminal, on the same machine and account that runs the client. Over SSH or without a browser, add `--no-browser`. Then retry `auth_status`, and restart the client if it still says not found.
   - `mode: service_account`: `GOOGLE_APPLICATION_CREDENTIALS` is set and overrides the saved login. The service account email needs access to the property in Search Console.
   - `verified: false` is normal. It means the local check didn't contact Google, not that Google rejected anything.
   - `defaultProperty` present: calls without `property` use it. Plain `{}` is enough here; `discoverProperty` isn't needed when you call `list_properties` next.

3. **Live access and properties.** `list_properties` with `{}`. It returns every readable property with its permission level.
   - Empty list: this Google account has no verified properties. Sign in with the account that has Search Console access (`npx @sensaiio/gsc auth logout`, then `auth login`), or have a property owner add the account in Search Console under Settings → Users and permissions.
   - An error that says the login expired or was rejected: ask the user to run `auth login` again.

4. **Pick the property.** Explain the two forms:
   - `sc-domain:example.com` is a Domain property. It covers all subdomains and both http and https.
   - `https://www.example.com/` is a URL-prefix property. It covers only that exact prefix, including the scheme and trailing slash.
   - Use the exact string from `list_properties`. Match the user's site name to the property's domain (e.g. "the Vestigio site" to `sc-domain:vestigio.agency`). If the user names a site that appears in two forms, prefer the Domain property unless they want one subdomain or prefix. If nothing matches, or several could, say so and ask; don't guess.
   - `get_property` with `{"property":"<id>"}` is optional; `list_properties` already shows the permission level.

5. **Optional default,** so the user doesn't have to name the site every time. The user (not you) can do one of these:
   - set `GSC_PROPERTY=sc-domain:example.com` in the MCP server's `env` in the client config, or in a `.env` file in the server's working folder;
   - create `gsc-default-property.json` with `{"property":"sc-domain:example.com"}` in the sensai config folder (`~/.config/sensai`, or `%USERPROFILE%\.config\sensai` on Windows).
   Restart the client afterwards. You shouldn't write or read files in that folder.

6. **Smoke test.** Run one small query to prove it works. `query_performance`:
   ```json
   {"property":"sc-domain:example.com","days":7,"dimensions":[]}
   ```
   `days: 7` ends 3 days ago by default, because recent data is not final yet. Report clicks and impressions with the returned dates, labelled as Pacific Time, and say why the window ends a few days ago.

7. **Update or old version.** The server is registered without a version pin (`npx -y @sensaiio/gsc`), so a full restart of the client loads the latest release and keeps the login; no reinstall or new sign-in is needed. The tools don't report their version; the client's MCP server list may show it, and `npx -y @sensaiio/gsc --version` prints it in a shell (`npm view @sensaiio/gsc version` shows the latest). If it's still old after a restart, look for a global install (`npm ls -g @sensaiio/gsc`; `npm i -g @sensaiio/gsc@latest` or `npm uninstall -g @sensaiio/gsc`), a version pin in the client's `gsc` entry, or a stale npx cache (`npm cache npx ls`, then `npm cache npx rm <key>` on npm 11, or delete the `_npx` folder in `npm config get cache` with the client closed). Ask before changing global packages or configs. See the README section "Updating".

## Common errors

| Message or symptom | Fix |
|---|---|
| "no permission" or property not found | Use the exact ID from `list_properties`. `example.com` alone isn't valid. A URL-prefix property needs the scheme and trailing slash. Google can report a property that doesn't exist as "no permission". |
| Several properties and no property passed | Pass `property` explicitly, or set a default (step 5). |
| Export refused or "requires approval" in a headless run | Approve only `export_performance`: in Codex, `[mcp_servers.gsc.tools.export_performance]` with `approval_mode = "approve"`; in Claude Code, `--allowedTools mcp__gsc__export_performance`. |
| Export files are not in the project | MCP writes under the server's working directory, shown in the export result as `working_directory`. |
| GUI client can't find `npx` (macOS/Linux) | Use the full path to `npx`, or add the Node bin folder to the server's `env.PATH`. |
| A new feature or fix is missing | Old version still running. See step 7. |
| `429` or quota | Wait and retry later; use shorter ranges and fewer parallel calls. |
| "Search Console API is not enabled" | Only with your own OAuth client or service account: enable the Google Search Console API in that Google Cloud project. |

## Answer format

Short and concrete: what you checked (`auth_status`, `list_properties`), the result, the property to use (exact ID), the test result, and any command the user must run themselves. Don't guess about the user's account (e.g. from an email address) beyond what the tools return.
