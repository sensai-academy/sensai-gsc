# Security policy

`sensai-gsc` is a read-only tool. It requests only the `https://www.googleapis.com/auth/webmasters.readonly` scope and contains no call to any Search Console write endpoint. A change that adds a write call or a wider scope will not be accepted.

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's private reporting:
https://github.com/sensai-academy/sensai-gsc/security/advisories/new

Include what you found, how to reproduce it, and the version (`sensai-gsc --version`). You will get a first answer within a few working days.

Examples of what to report: token or key leaks (logs, files, permissions), anything that makes the tool call a write endpoint or request a wider scope, path traversal in the export folder, a way to run commands through crafted input, or a bypass of the OAuth `state`/PKCE checks.

## Handling credentials

- Never commit a service account key, `gsc-token.json`, or `.env`. The provided `.gitignore` blocks the common names, and `sensai-gsc check` verifies this in service-account mode.
- If a key was committed, deleting the commit is not enough: delete the key in Google Cloud and create a new one.
- To remove a login: `sensai-gsc auth logout`, or remove the app at https://myaccount.google.com/permissions.

## Supported versions

Only the latest release receives fixes.
