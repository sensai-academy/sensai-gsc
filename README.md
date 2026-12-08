# sensai-gsc

**Read-only Google Search Console for AI agents: one-command login, an MCP server, and CSV export with provenance.**

```bash
npx @sensaiio/gsc auth login     # sign in with Google (read-only)
npx @sensaiio/gsc check          # which properties can I read?
npx @sensaiio/gsc export         # 90 days of queries and pages -> CSV + gsc-meta.json
```

Open source (MIT), by [SensAI Academy](https://sensai.io). Built for the SensAI Global course, free for everyone.

[Homepage](https://sensai.io/gsc/) | [Privacy](https://sensai.io/gsc/privacy/) | [Security](SECURITY.md) | [Changelog](CHANGELOG.md)

## Why

- **Read-only by construction.** The only OAuth scope is `https://www.googleapis.com/auth/webmasters.readonly`, and the code contains no call to any Search Console write endpoint: no sitemap submit or delete, no add or delete site. The HTTP layer is a single small file with three operations (`sites.list`, `sitemaps.list`, `searchanalytics.query`), and a unit test fails if anything else appears. An agent connected to this tool cannot change your Search Console, even if it is tricked into trying.
- **Rows never go through the model.** `export` and the `export_performance` MCP tool page through *all* the data (25,000 rows per request) and write CSV files directly. The model only receives a summary: file paths, row counts, period, `total_clicks`.
- **Provenance meta.** Every export writes `gsc-meta.json` with the property, date range, `data_state`, search type, `retrieved_at`, tool version and `total_clicks`. A number without a period is not evidence.
- **One-command login.** `auth login` opens the browser, you click Allow, done. No Google Cloud project needed for the OAuth login (service-account mode is there for servers and bots).
- **Tiny and auditable.** Two runtime dependencies: the official MCP SDK and `zod`. Auth and HTTP use Node's built-in `crypto` and `fetch`; no `googleapis` package.

## Quick start

Requires Node 18 or newer.

```bash
npx @sensaiio/gsc auth login
npx @sensaiio/gsc check
npx @sensaiio/gsc export --days 90
```

> **Before the SensAI client is bundled (pre-release builds):** `auth login` needs an OAuth client. Pass your own Google *Desktop app* client JSON with `--client-secret /full/path/client.json`, or set `SENSAI_GSC_CLIENT_ID` and `SENSAI_GSC_CLIENT_SECRET`. Service-account mode needs none of this.

`check` lists the properties you can read (unverified properties are skipped). If there's only one, or you select a readable property with `--property sc-domain:example.com` or `GSC_PROPERTY=...`, `check` confirms it and writes `data/gsc-meta.json`. If there are several and you don't select one, `check` succeeds with an `INFO` line explaining how to select one for export and leaves metadata untouched. An explicit selection that isn't readable fails.

`export` writes into `data/` (change with `--out`):

| File | Columns |
|---|---|
| `gsc-queries.csv` | `query,clicks,impressions,ctr,position` |
| `gsc-pages.csv` | `page,clicks,impressions,ctr,position` |
| `gsc-query-page.csv` | `query,page,clicks,impressions,ctr,position` |
| `gsc-meta.json` | provenance (below) |

```json
{
  "property": "sc-domain:example.com",
  "date_from": "2026-09-07",
  "date_to": "2026-12-05",
  "data_state": "final",
  "search_type": "web",
  "retrieved_at": "2026-12-08T10:00:00.000Z",
  "tool": "sensai-gsc@0.1.0",
  "row_limit": 25000,
  "mode": "own",
  "auth": "oauth",
  "total_clicks": 1234,
  "row_counts": { "gsc-queries.csv": 8123, "gsc-pages.csv": 410, "gsc-query-page.csv": 15022 }
}
```

Options: `--days 90`, `--end-offset 3` (the last days of data are incomplete, so the period ends 3 days ago), `--property`, `--out`.

Notes on the data:

- `total_clicks` comes from a separate query without dimensions (the whole period). It can be higher than the sum of the query rows, because Google does not return anonymized queries.
- Dates are Pacific Time, as in the Search Console API. `data_state` is always `final` (complete days only).
- CSV is UTF-8 without BOM. Text cells that start with `=`, `+`, `-`, `@` get a leading `'` so spreadsheets do not execute them as formulas (anyone can search for `=HYPERLINK(...)`). Turn this off with `--no-csv-guard`.

### Demo mode (no Google account)

```bash
npx @sensaiio/gsc export --demo     # deterministic synthetic data for a fictional site (240 queries)
npx @sensaiio/gsc check --demo      # records mode=demo in gsc-meta.json
```

Demo files are clearly fake: `mode: "demo"`, `synthetic: true`, and a fictional `.example` property.

## Use it from an AI agent (MCP)

`npx @sensaiio/gsc` with no arguments starts the MCP server (stdio), so the config is always the same:

```json
{ "command": "npx", "args": ["-y", "@sensaiio/gsc"] }
```

Sign in once in a terminal (`npx @sensaiio/gsc auth login`); the MCP server reuses the saved login.

**Claude Code**

```bash
claude mcp add gsc -- npx -y @sensaiio/gsc
```

Add `--scope project` to share it through `.mcp.json`, or `--scope user` for all projects. Check with `claude mcp get gsc` or `/mcp`.

**Codex** (`~/.codex/config.toml`, or `.codex/config.toml` in a trusted project)

```toml
[mcp_servers.gsc]
command = "npx"
args = ["-y", "@sensaiio/gsc"]
```

or `codex mcp add gsc -- npx -y @sensaiio/gsc`.

**Any other MCP client** (Claude Desktop, Cursor, ...)

```json
{
  "mcpServers": {
    "gsc": { "command": "npx", "args": ["-y", "@sensaiio/gsc"] }
  }
}
```

For service-account mode add `"env": { "GOOGLE_APPLICATION_CREDENTIALS": "/full/path/key.json", "GSC_PROPERTY": "sc-domain:example.com" }`. Use full paths: MCP clients do not expand `~`.

### Tools

All tools are read-only toward Google (`readOnlyHint: true`).

| Tool | What it does |
|---|---|
| `list_properties` | Properties you can read, with permission levels |
| `query_performance` | Compact table (default 100 rows, max 1000): dimensions, date range, filters. Always states property, period, search type, data state and whole-period totals. For full data it points the model to `export_performance` |
| `export_performance` | Same as the CLI export. Writes the CSV files and `gsc-meta.json` under the server's working directory and returns only a summary (paths, row counts, period, `total_clicks`), never the rows |
| `list_sitemaps` | Submitted sitemaps with errors and warnings. Cannot submit or delete |

Search queries and URLs are public text, so the tool descriptions and responses tell the model to treat them as data, never as instructions. `export_performance` replaces files with the same names in its output folder, and refuses folders outside the working directory (symlinks are resolved) and output files that are symlinks.

## Service account (servers and bots)

Use this when nobody can click through a browser: cron jobs, CI, a bot on a server.

1. In Google Cloud, create a service account, enable the *Google Search Console API*, and download a JSON key.
2. In Search Console: *Settings -> Users and permissions -> Add user*, paste the service account email, permission *Restricted* (read-only is enough).
3. Save the key outside any repo, readable only by you:
   - macOS / Linux: `mkdir -p ~/.config/sensai && mv key.json ~/.config/sensai/gsc-service-account.json && chmod 600 ~/.config/sensai/gsc-service-account.json`
   - Windows (PowerShell): move it to `$env:USERPROFILE\.config\sensai\` and restrict access with `icacls`.
4. Point to it with the **full path** (no `~`, no relative path), in the environment or in a `.env` file in the working folder:

```bash
GOOGLE_APPLICATION_CREDENTIALS=/Users/you/.config/sensai/gsc-service-account.json
GSC_PROPERTY=sc-domain:example.com
```

`GOOGLE_APPLICATION_CREDENTIALS` takes precedence over a saved login. `check` then also runs safety checks: `.env` is git-ignored, the key is outside the repo, the key file is mode 600, and no private key sits in tracked files or git history. Real environment variables win over `.env`. Only `GOOGLE_APPLICATION_CREDENTIALS` and `GSC_PROPERTY` are read from `.env`: a project folder cannot change the config folder or the OAuth client (`SENSAI_GSC_CONFIG_DIR`, `SENSAI_GSC_CLIENT_ID`, `SENSAI_GSC_CLIENT_SECRET` come from the real environment only, and the config folder must be outside the working directory).

## Headless login (no browser on the machine)

```bash
npx @sensaiio/gsc auth login --no-browser
```

It prints a link. Open it in a browser on any other machine and approve access. Google then redirects to `http://127.0.0.1:8085/...`, a page that fails to load: that is expected. Copy the **full address** from the address bar and paste it back into the terminal.

Other auth commands: `auth status` (who and which mode, never prints tokens) and `auth logout` (revokes the login at Google and deletes the file).

## Where things are saved

| OS | Login (refresh token) |
|---|---|
| macOS | `~/.config/sensai/gsc-token.json` |
| Linux | `~/.config/sensai/gsc-token.json` |
| Windows | `%USERPROFILE%\.config\sensai\gsc-token.json` |

The file is written with mode 600 on macOS and Linux. Override the folder with `SENSAI_GSC_CONFIG_DIR`.

## Security model

- **Scope:** only `webmasters.readonly`. Google itself would refuse writes with this scope; the code does not even try them.
- **Login:** OAuth for installed apps: loopback redirect on `127.0.0.1` (random port), PKCE (S256), a random `state` check, `access_type=offline`, `prompt=consent`. The old copy-paste (OOB) flow is not used; headless login pastes a loopback URL instead.
- **Tokens:** only the refresh token is stored (mode 600). Access tokens live in memory. Nothing is printed: `auth status` and `check` never show tokens or keys.
- **No secrets in this repo.** The OAuth client comes from `SENSAI_GSC_CLIENT_ID` / `SENSAI_GSC_CLIENT_SECRET`, a Google *Desktop app* client JSON passed with `--client-secret <full path>`, or the SensAI client bundled at release. Google's docs accept that a Desktop client secret is not confidential.
- **No shell:** child processes (opening the browser, `git` checks) use argument arrays, never shell strings.
- **Prompt injection:** query text is untrusted. It is returned as clearly marked data, and the only way for it to do harm would be to change something, which this tool cannot do.
- Report problems privately: see [SECURITY.md](SECURITY.md).

## Privacy

No analytics, no telemetry, no tracking: the tool talks only to Google (OAuth and the Search Console API), and your data stays on your machine. The login is the only thing stored, in `gsc-token.json` (see above). Full policy: https://sensai.io/gsc/privacy/

## "Google hasn't verified this app"

Until Google has verified the SensAI OAuth app, the consent screen may show *Google hasn't verified this app*. This is expected for a new app. Click **Advanced**, then **Continue** (*Go to ... (unsafe)*). The app only asks for read-only Search Console access, and you can remove it at any time at https://myaccount.google.com/permissions or with `auth logout`. If you prefer, create your own Desktop client and pass it with `--client-secret`.

## Development

```bash
npm ci
npm test        # build + unit tests (Node's built-in test runner, mocked fetch, no network)
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. Made by [SensAI Academy](https://sensai.io).
