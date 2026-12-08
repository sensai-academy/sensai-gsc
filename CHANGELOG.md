# Changelog

## Unreleased

- `sensai-gsc check` lists multiple readable properties without failing when none is selected, and confirms that an explicitly selected property is readable. Export selection is unchanged.

## 0.1.0 - 2026-12-08

First release.

- `sensai-gsc auth login | status | logout`: Google OAuth for installed apps (loopback + PKCE, `--no-browser` for headless machines), refresh token in `~/.config/sensai/gsc-token.json` (mode 600).
- Service-account mode via `GOOGLE_APPLICATION_CREDENTIALS`, with `.env` support.
- `sensai-gsc check`: access check, property selection, `gsc-meta.json`, and service-account safety checks.
- `sensai-gsc export`: full paging, `gsc-queries.csv`, `gsc-pages.csv`, `gsc-query-page.csv`, provenance in `gsc-meta.json`; `--demo` synthetic dataset.
- MCP server (stdio): `list_properties`, `query_performance`, `export_performance`, `list_sitemaps`, all read-only.
- Hardening: `.env` is limited to an allowlist; the export folder is checked with realpath and symlinked outputs are refused.
- Read-only by construction: scope `webmasters.readonly`, three API operations, enforced by a test.
