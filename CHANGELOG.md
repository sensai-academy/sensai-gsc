# Changelog

## 0.1.2 - 2026-12-08

- Record the exported property's permission and check time in every real export, even without a prior `check`. A check for another property leaves export metadata untouched.
- Leave metrics omitted by Google blank in CSVs and MCP tables, including for Discover and Google News.
- Reject incomplete, impossible, reversed, or future explicit MCP date ranges before contacting Google.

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
