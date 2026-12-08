# SensAI · Google Search Console

**Free, read-only Google Search Console for AI agents, with one-command login, MCP tools, and CSV export.**

[![npm version](https://img.shields.io/npm/v/@sensaiio/gsc)](https://www.npmjs.com/package/@sensaiio/gsc) [![CI](https://github.com/sensai-academy/sensai-gsc/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sensai-academy/sensai-gsc/actions/workflows/ci.yml) [![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[SensAI Academy](https://sensai.io/en/) · [Product home](https://sensai.io/gsc/) · [Privacy policy](https://sensai.io/gsc/privacy/) · [Changelog](CHANGELOG.md)

## What it is

`sensai-gsc` lets you list your Search Console properties, check sitemaps, query performance, and export queries and pages to CSV. Use it as a CLI or connect its local MCP server to Claude Code, Codex, or another MCP client. Use the `gsc-meta.json` alongside a data export to verify its property, dates, and totals.

## Why read-only

The only OAuth scope is `https://www.googleapis.com/auth/webmasters.readonly`. The code calls exactly three Search Console operations: `sites.list`, `sitemaps.list`, and `searchanalytics.query`. It cannot add or delete properties or sitemaps. A test enforces the API and scope allowlist. OAuth uses a local loopback redirect, PKCE (S256), and a state check.

## Requirements

- Node.js 18 or newer, with `npm` and `npx` available.
- A Google account with access to at least one verified Search Console property. A service account also works if it's been granted access. No Google account is needed for demo mode.

## Install and quick start

From the folder where you want the exports:

```bash
npx @sensaiio/gsc auth login
npx @sensaiio/gsc check
npx @sensaiio/gsc export
```

`npx` fetches the package if needed. You can also install it with `npm install -g @sensaiio/gsc` and then run `sensai-gsc` directly. `auth login` opens Google consent using the bundled SensAI Desktop OAuth client; you do not need to create your own Google Cloud project for this login. The consent screen asks only for read-only Search Console access.

`check` lists readable properties and skips unverified ones. It confirms the selected property and writes `data/gsc-meta.json` if you have one readable property or select one explicitly. If there are several and none is selected, `check` exits successfully, prints a runnable example and a `.env` alternative, and leaves metadata untouched. An explicitly selected property that isn't readable fails.

Try the deterministic synthetic dataset without signing in:

```bash
npx @sensaiio/gsc check --demo
npx @sensaiio/gsc export --demo
```

`check --demo` records that the access check was skipped. `export --demo` generates clearly labeled synthetic data for a fictional `.example` property.

## Connect an MCP client

Sign in once with `npx @sensaiio/gsc auth login` on the machine that runs the MCP server. The server reuses the saved login, or uses `GOOGLE_APPLICATION_CREDENTIALS` when configured. It uses stdio, not a hosted endpoint.

### Claude Code

```bash
claude mcp add gsc -- npx -y @sensaiio/gsc
```

Verify setup with `claude mcp get gsc` or `/mcp`. Use `--scope project` before `gsc` to share through `.mcp.json`, or `--scope user` to use it across projects.

### Codex

```bash
codex mcp add gsc -- npx -y @sensaiio/gsc
```

Or add this to `~/.codex/config.toml` (or `.codex/config.toml` in a trusted project):

```toml
[mcp_servers.gsc]
command = "npx"
args = ["-y", "@sensaiio/gsc"]
```

### Claude Desktop, Cursor, or another MCP client

```json
{
  "mcpServers": {
    "gsc": { "command": "npx", "args": ["-y", "@sensaiio/gsc"] }
  }
}
```

For clients with an `env` section, set `GSC_PROPERTY` there to default to a property. For service-account mode, set `GOOGLE_APPLICATION_CREDENTIALS` to an absolute path on the machine running the client.

## MCP tools reference

All tools are read-only toward Google. `export_performance` advertises `readOnlyHint: false` because it writes or replaces local files; MCP clients may ask for approval. The other tools advertise `readOnlyHint: true`. For tools that need a property, pass `property`, set `GSC_PROPERTY`, or rely on automatic selection when exactly one property is readable.

| Tool | Purpose and inputs |
|---|---|
| `list_properties` | Lists readable properties and their permission levels. No arguments. |
| `query_performance` | For a small slice in context: compact Markdown preview, full page in `structuredContent.rows` (arrays matching `columns`), and whole-period totals for the same filters and aggregation. `rowLimit` defaults to 100 and maxes out at 25,000. `startRow` defaults to 0; if `hasMore` is true, reuse the request with `startRow: nextStartRow`. Defaults to 28 days. |
| `export_performance` | For larger slices: pages through the rows Google exposes. Returns only paths, counts, and provenance, not rows. Defaults to 90 days and `out: "data"` relative to the server's working directory. With no slice options, it writes the original three CSVs and `gsc-meta.json`. With any slice option below (or `name`), it writes `<name>.csv` and `<name>.meta.json`; `name` defaults to `gsc-slice`. |
| `list_sitemaps` | Lists submitted sitemaps with status, errors, and warnings for `property`. |
| `get_sitemap` | Reads details about the submitted sitemap at `feedpath` (full URL), including submitted URL counts by type. |
| `inspect_url` | Reads the Google-indexed status of `inspectionUrl` (full URL under the property), optionally localized using `languageCode` such as `en-US`. Not a live test and cannot request indexing. |

**Slice options for `query_performance` and `export_performance`:**

| Input | Meaning |
|---|---|
| `startDate`, `endDate` | Provide both as real, ordered `YYYY-MM-DD` dates, inclusive and not in the future in Pacific Time. Otherwise use `days` (1–500) and `endOffset` (0–30, default 3). `days` and `endOffset` alone do not trigger a custom export. |
| `dimensions` | Ordered unique values: `query`, `page`, `country`, `device`, `date`, `searchAppearance`, `hour`, `brandedClassification`. Defaults to `["query"]`; `[]` for totals only. Group by `searchAppearance` alone, then filter by a returned appearance to break it down further. |
| `filters` or `dimensionFilterGroups` | One array of `{dimension, operator, expression}` (AND), or an array of `{groupType: "and", filters: [...], filterLists: [...]}` groups. Operators: `equals` (default), `notEquals`, `contains`, `notContains`, `includingRegex`, `excludingRegex` (RE2). Google does not support OR groups, but a `filterLists` entry like `{dimension: "country", expressions: ["pol", "fra"]}` matches any listed value. Lists are supported for country and device only. Filters cannot use `date` or `hour`. See Google's [field-specific restrictions](https://developers.google.com/webmaster-tools/v1/searchanalytics/query#request-body). |
| `searchType` | `web` (default), `image`, `video`, `news`, `discover`, `googleNews`, `webMultimodal`. |
| `aggregationType` | `auto` (default), `byPage`, `byProperty`, `byNewsShowcasePanel`. For page grouping or filtering, prefer `auto`; `byProperty` is incompatible with pages, Discover, and Google News. |
| `dataState` | `final` (default), `all` (includes partial recent days), `hourly_all` (required with `hour`, which Google retains for up to 10 days). For recent hourly data use `endOffset: 0`. Check `structuredContent.metadata` for Google's first incomplete date or hour when present. |

Try asking your agent: “Show clicks by country and device for `/blog/` pages in the last 28 days”; “Export all image-search queries from Poland for December 2026 as `poland-images`”; or “Inspect whether `https://example.com/blog/` is indexed.”

For more than a few hundred rows, prefer `export_performance`. It replaces files with the same names. Custom names use letters, digits, hyphens, and underscores, start with a letter or digit, and cannot use Windows device names or overwrite the legacy course CSVs. Custom outputs must be inside the working directory with no symlinked directories or destination files. Google [exposes at most about 50,000 rows per day per search type](https://developers.google.com/webmaster-tools/v1/how-tos/all-your-data#data_limits), can omit lower-ranked rows, and anonymizes some queries. Final data is typically delayed 2–3 days. Totals come from a separate ungrouped request and can exceed the sum of rows. An export that exceeds 250,000 rows or 100 pages fails instead of silently truncating; split large requests into shorter date ranges.

Google generally retains about 16 months of data; older dates may return no rows. Metrics Google omits are blank in tables and CSVs, and `null` in totals if Google returns a totals row without that metric.

## CLI reference

Use `sensai-gsc` after a global install, or replace it with `npx @sensaiio/gsc`.

| Command | Flags and behavior |
|---|---|
| `auth login` | `--no-browser` prints the authorization URL for headless use. `--client-secret <path>` uses your own Google Desktop client JSON (absolute path). |
| `auth status` | Shows the active credential mode and checks whether Google accepts the credentials. |
| `auth logout` | Attempts to revoke the saved OAuth login, then deletes the local token. Does not manage service-account keys. |
| `check` | `--property <name>` checks one exact property, `--out <dir>` changes the metadata folder (default `data`), and `--demo` records a skipped check without talking to Google. |
| `export` | `--property <name>` selects a property, `--days <1–500>` sets the range length (default 90), `--end-offset <0–30>` sets how many days ago it ends (default 3), and `--out <dir>` sets the output folder (default `data`). `--demo` writes synthetic files. `--no-csv-guard` disables spreadsheet formula escaping on a real export. |
| `mcp` | Starts the stdio MCP server. No arguments also starts it when stdin is not a terminal. |
| `--help` (`-h`, `help`), `--version` (`-v`) | Print usage or version and exit. |

Real CLI export picks a property in this order: `--property`, `GSC_PROPERTY`, a real property saved in the selected output folder's `gsc-meta.json`, then the account's only readable property. The date range is inclusive. Relative ranges are calculated from today's UTC date; Google interprets the resulting dates in Pacific Time. The defaults are web search and `data_state: final`.

For a custom dataset use `--name`, `--dimensions` (comma-separated, or `--dimensions=''` for totals only), repeatable `--filter 'dimension operator expression'` or `--filter-list 'country pol,fra'`, `--search-type`, `--aggregation-type`, `--data-state`, and/or `--start-date` plus `--end-date`. The values match the MCP options above. Repeated filters or lists are ANDed. These flags cannot be combined with `--demo`.

```bash
sensai-gsc export --dimensions query,country --filter 'country equals pol' \
  --search-type image --name my-slice --days 28
```

## Output files and metadata

| File | Columns, in order |
|---|---|
| `gsc-queries.csv` | `query,clicks,impressions,ctr,position` |
| `gsc-pages.csv` | `page,clicks,impressions,ctr,position` |
| `gsc-query-page.csv` | `query,page,clicks,impressions,ctr,position` |
| `gsc-meta.json` | Provenance, not a CSV. |

`gsc-meta.json` includes these fields after export:

| Fields | Meaning |
|---|---|
| `property`, `date_from`, `date_to` | Property and inclusive reporting period. |
| `data_state`, `search_type` | `final` and `web` for exports. |
| `retrieved_at`, `tool`, `row_limit` | UTC export timestamp, tool/version, and page size (25,000). |
| `mode`, `auth` | `own` or `demo`; real exports identify `oauth` or `service_account`. |
| `permission_level`, `checked_at` | Permission for the exported property and UTC time of the access lookup. Demo export sets these and `auth` to `null` because it does not contact Google. |
| `total_clicks` | Whole-period clicks from a separate query without dimensions; may exceed the sum of query rows because Google omits anonymized queries. |
| `row_counts` | Additional field with the number of rows per CSV. |
| `synthetic`, `demo_notice` | Added by demo export to mark fictional data. |

A successful real `check` can also record the property, mode, auth type, permission level, and check time. `check --demo` records `status: "skipped (mode=demo)"` and the check time. Neither check overwrites existing export metadata; use a different `--out` folder to save the check separately.

A custom CSV uses your dimensions in order followed by `clicks,impressions,ctr,position`. Its `<name>.meta.json` records the property, dates, dimensions, filter groups, search and aggregation types, data state, row count, totals, tool version, retrieval time, and the same access provenance (`permission_level` and `checked_at`) and per-file `row_counts` as a default export. Custom exports don't modify `gsc-meta.json`.

CSV files are UTF-8 without a BOM and are always comma-delimited. Cells containing semicolons or tabs are quoted so spreadsheets that use those separators do not split the cell. The formula guard prefixes an apostrophe to formula-like text, including text after a potential separator. Disable it only if you control how the files will be read.

## Configuration

| Setting | Purpose |
|---|---|
| `GSC_PROPERTY` | Exact name, e.g. `sc-domain:example.com` or `https://example.com/`. `--property` overrides it. |
| `GOOGLE_APPLICATION_CREDENTIALS` | Absolute path to a service-account JSON key. This mode takes precedence over a saved OAuth login. |
| `SENSAI_GSC_CONFIG_DIR` | Override the login folder with an absolute path outside the working directory. |
| `SENSAI_GSC_CLIENT_ID`, `SENSAI_GSC_CLIENT_SECRET` | Use a custom Desktop OAuth client for `auth login`. `--client-secret <path>` takes precedence, then these variables, then the bundled client. |

Only `GSC_PROPERTY` and `GOOGLE_APPLICATION_CREDENTIALS` can be loaded from a `.env` in the working directory. Non-empty environment values take precedence. Example `.env` (add it to `.gitignore`):

```dotenv
GSC_PROPERTY=sc-domain:example.com
GOOGLE_APPLICATION_CREDENTIALS=/full/path/outside/the/repo/service-account.json
```

Omit the credentials setting to use your saved OAuth login. Never put key contents in `.env`.

## Headless and server use

For an interactive login on a machine without a browser:

```bash
npx @sensaiio/gsc auth login --no-browser
```

Open the printed link in a browser on any machine. After consent, copy the full `http://127.0.0.1:8085/...` URL from the address bar back into the terminal, even if the browser reports that the page could not load. The URL contains an authorization code. Paste it only into your own terminal, never into a chat, website, or support message.

For unattended jobs, create a service account in a Google Cloud project with the Google Search Console API enabled. Add the account's email under **Search Console → Settings → Users and permissions**; Restricted is enough. Store its JSON key outside the repo, mode `600` on macOS/Linux (restrict access to your account on Windows), and set `GOOGLE_APPLICATION_CREDENTIALS` to the absolute path. `check` verifies file location, permissions on macOS/Linux, and, for Git projects, checks `.env` and scans tracked files and history for private keys. On Windows, Git checks are skipped with a warning if Git for Windows is not found under Program Files.

## Troubleshooting

| Symptom | What to do |
|---|---|
| Search Console API is not enabled | In the Google Cloud project for your service account or custom OAuth client, enable **Google Search Console API** under **APIs & Services → Library**. Wait a couple of minutes and retry. If you see this with the bundled client, report an issue without including credentials. |
| Several properties, or property not found | Run `check` for the readable list. Pass the exact value with `--property` or set `GSC_PROPERTY`; for URL-prefix properties include the scheme and trailing slash if listed. Verify the signed-in account was granted access in Search Console. |
| `429` or quota errors | Requests already retry transient failures with backoff. Wait before retrying, narrow the date range or filters, and avoid concurrent broad requests. For heavy usage, use your own OAuth client or service account to avoid the bundled client's shared quota. |
| Timeout or export safety limit | Google requests time out after 30 seconds. An export fails before writing files if a table needs more than 250,000 rows or 100 page requests. Check your connection or retry with a shorter date range. |

## Privacy and data flow

The tool has no telemetry. It contacts Google for OAuth and Search Console, and stores its files locally. The MCP client receives tool results: compact queries include rows in the conversation, while MCP and CLI exports write rows directly to local CSV and return only summaries. Your client may process tool results according to its own privacy policy. Search queries and URLs are untrusted data, not instructions. See the [privacy policy](https://sensai.io/gsc/privacy/).

Refresh tokens are saved in `~/.config/sensai/gsc-token.json` on macOS/Linux (mode `600`) and `%USERPROFILE%\.config\sensai\gsc-token.json` on Windows, unless `SENSAI_GSC_CONFIG_DIR` is set. Access tokens stay in memory. The bundled Google Desktop client is a public client; it contains no user tokens or service-account private keys.

## Logout and revoke

```bash
npx @sensaiio/gsc auth logout
```

This deletes the saved login and attempts to revoke it at Google. If revocation could not be confirmed, remove the app in [Google Account permissions](https://myaccount.google.com/permissions). For a service account, remove its property access in Search Console and revoke the key in Google Cloud if it is no longer needed.

## Contributing and releases

See [CONTRIBUTING.md](CONTRIBUTING.md). To run the mocked unit tests locally:

```bash
npm ci
npm test
```

Maintainers: the tag-triggered [publish workflow](.github/workflows/publish.yml) uses [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) (OIDC, no npm token). Before pushing a release tag, configure `sensai-academy/sensai-gsc` and `publish.yml` as an allowed GitHub publisher for `@sensaiio/gsc` on npmjs.com. If the package settings are not available yet, resolve the initial package setup before tagging.

## Security

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Never post tokens or service-account keys in issues or pull requests.

## License

[MIT](LICENSE). Made by [SensAI Academy](https://sensai.io/en/).
