# Changelog

## Unreleased

- Docs: added an Updating section to the README, the OS guides, the agent guide and the `gsc-setup` skill. The `gsc` entry has no version pin, so a full client restart loads the latest release and keeps the login. Covers checking the running version, global installs, project dependencies, pinned configs and clearing the npx cache on macOS, Windows and Linux. No code changes.

## 0.7.0 - 2026-12-09

- Query or export Google's generative AI traffic with `scope: "generativeAi"` in MCP and `--scope generativeAi` in the CLI. Analyze named AI exports without a position metric; the original course export is unchanged.
- Discover YouTube, Instagram, TikTok and X platform properties, display their handles when available, and select or remember their exact `sc-creator-profile:` IDs.
- Added agent and OS examples for AI traffic and platform properties. OAuth access remains read-only.

## 0.6.0 - 2026-12-09

- Add `sensai-gsc install`, a single setup command for any agent: `npx -y @sensaiio/gsc install`. It signs in if needed, using the same read-only flow as `auth login`; it fetches no data and writes no CSVs. Then it detects Claude Code, Codex, Claude Desktop, Cursor, VS Code and Windsurf on macOS, Windows and Linux, asks which ones to connect (all selected by default), and adds the `gsc` MCP server. Claude Code and Codex are set up through their own CLIs. The other clients get a merged JSON or TOML entry, with a backup made first. Existing `gsc` entries are never replaced, and running the command again changes nothing. Native Windows uses the `cmd /c` wrapper.
- Flags: `--yes`, `--client NAME` (repeatable), `--dry-run`, `--no-login`, plus `--no-browser` and `--client-secret` for sign-in.
- Add `sensai-gsc uninstall` (also `install --remove`), which removes only the `gsc` entries, with backups first.
- The summary explains how to restart or verify each client, suggests first prompts and offers `skills install`, which it doesn't run itself. Existing commands, flags, defaults, MCP tool names, the token path and environment variables are unchanged.

## 0.5.0 - 2026-12-09

- Add seven single-task Agent Skills in `skills/`: setup and troubleshooting, a 28-day traffic check with top movers, low-CTR queries at positions 4–15, query-to-page mapping and competing pages, URL Inspection triage, a sitemap check, and large exports analyzed with `analyze_export`. They work in Claude Code, Codex and other Agent Skills clients and ship in the npm package.
- Add `sensai-gsc skills list` and `sensai-gsc skills install [--agent claude|codex|all] [--project | --dir PATH]`, which copy the skills to `~/.claude/skills` and `~/.agents/skills` (`%USERPROFILE%` on Windows). Claude Code users can also add the repository as a plugin marketplace.
- Document skill installation for each agent and OS. Course commands, flags, CSV and metadata formats, defaults, MCP tool names, the token path and environment variables are unchanged.

## 0.4.2 - 2026-12-09

- After browser or headless sign-in, print optional `check` and `export` commands and list the MCP tools. Login saves only the token; run a separate export command or ask the agent to export when you want files. The course commands, flags, defaults, and CSV and metadata formats are unchanged.

## 0.4.1 - 2026-12-09

- Tell MCP agents to pass the exact property when the user names a site, or use a known default. If no default exists, ambiguous calls list the readable choices. URL Inspection can infer a unique covering property when neither an explicit property nor a configured default is available.
- Keep the UTC-anchored course export window unchanged and stop warning about its default end date. User-selected recent end dates still warn against the Pacific reporting cutoff.
- Explain that `auth_status.verified: false` describes a local-only credential check, not a Google rejection. Use `list_properties` for a live access check.

## 0.4.0 - 2026-12-09

- Add the read-only MCP tool `analyze_export` for filtering, grouping, aggregate metrics, distinct counts, ranking, and comparing two exported periods without a shell or Google calls.
- Label capped MCP query pages as truncated previews, count omitted rows and suggest the equivalent `export_performance` call.
- Explain MCP property defaults during initialization; report configured and sole readable defaults in `auth_status`. Support an optional operator-managed default in the existing config directory.
- Anchor fresh relative ranges and `endOffset: 0` to Pacific reporting dates. Course command names, flags, CSVs, metadata fields and finalized defaults are unchanged.

## 0.3.0 - 2026-12-08

- Fix hourly analytics totals and reject `date` + `hour`; improve invalid-date, empty-data, property-selection, and out-of-property inspection guidance.
- Add MCP initialize instructions, local `auth_status`, `get_property`, optional unverified properties and sitemap-index filtering. Add JSON CLI commands for properties, Search Analytics, sitemaps and URL Inspection, with the read-only scope unchanged.
- Add opt-in ranking of available query rows before paging and a configurable MCP query response size cap. Return query rows once in structured output. Export summaries include whole-period totals and a small sample per file.
- Accept absolute MCP export paths inside the server's working directory. Keep course filenames, CSV columns and defaults unchanged; real `gsc-meta.json` adds a note about anonymized query rows.
- Add packed CLI and MCP smoke tests for Ubuntu, macOS and Windows (cmd and PowerShell), setup guides for each OS and WSL, and a Google API coverage matrix. New PR pushes no longer cancel running or queued CI checks.
- MCP Registry publishing (`server.json`) now runs in CI after npm releases, via GitHub OIDC.

## 0.2.2 - 2026-12-08

- Package homepage now points to the product page, https://sensai.io/gsc/.
- Added MCP Registry metadata (`mcpName` in package.json and `server.json`) and Glama metadata (`glama.json`).
- No code or tool changes.

## 0.2.1 - 2026-12-08

- Include the untrusted-data notice, export guidance, and CSV reading instructions in MCP structured results as well as text.
- Explain final-data delays, date ranges for comparisons, click sorting, and when to export; warn about recent end dates even when final data was requested.
- Give MCP-specific fixes for property and date errors, including exact property discovery and domain-property suggestions. Course tool names, inputs, and CSV/metadata formats stay the same.
- Document MCP inputs and outputs, headless export approval, CLI export flags, and CSV provenance, and add an [agent guide](docs/agents.md) with practical Search Console recipes.

## 0.2.0 - 2026-12-08

- Expanded MCP Search Analytics slices with ordered dimensions, filter groups, explicit dates, search and aggregation types, hourly data, and verified pagination up to 25,000 rows per page.
- Added named custom CSV exports with request provenance and totals to MCP and CLI. The legacy course commands, file names, CSV columns, and defaults stay the same.
- Added read-only `inspect_url` and `get_sitemap` MCP tools; no OAuth scope changes.
- Kept CI on Linux, macOS, and Windows while reducing the macOS and Windows matrix. Concurrent PR runs replace stale PR runs, never main pushes.
- Record the exported property's permission, check time, and per-file row counts in export metadata, even without a prior `check`. `check` cannot relabel an existing export.
- Leave metrics omitted by Google blank in CSVs and MCP tables, including for Discover and Google News; use `null` for omitted totals.
- Reject incomplete, impossible, reversed, or future explicit date ranges in MCP and CLI before contacting Google.

## 0.1.1 - 2026-12-08

- Harden CSV formula escaping for spreadsheet locales that use semicolons or tabs.
- On Windows, use absolute system and installation paths for the browser opener and Git checks.
- Mark MCP `export_performance` as writing local files; all tools remain read-only toward Google.
- Bound Google requests and export pagination. Harden Git safety checks and headless login messages.

## 0.1.0 - 2026-12-08

First release.

- `sensai-gsc auth login | status | logout`: bundled SensAI Desktop OAuth client (loopback + PKCE, `--no-browser` for headless machines), with custom clients still supported. The refresh token stays in `~/.config/sensai/gsc-token.json` (mode 600 on macOS/Linux).
- Service-account mode via `GOOGLE_APPLICATION_CREDENTIALS`, with `.env` support.
- `sensai-gsc check`: access check, property selection, `gsc-meta.json`, and service-account safety checks. Multiple readable properties are listed without error when none is selected. An explicitly selected property must be readable.
- `sensai-gsc export`: full paging, `gsc-queries.csv`, `gsc-pages.csv`, `gsc-query-page.csv`, provenance in `gsc-meta.json`; `--demo` synthetic dataset.
- MCP server (stdio): `list_properties`, `query_performance`, `export_performance`, `list_sitemaps`, all read-only.
- Hardening: `.env` is limited to an allowlist; the export folder is checked with realpath and symlinked outputs are refused.
- Read-only by construction: scope `webmasters.readonly`, three API operations, enforced by a test.
