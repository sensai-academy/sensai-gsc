# Contributing

Thanks for helping. This project is small on purpose.

## Ground rules

1. **Read-only stays read-only.** No write endpoints, no scope other than `webmasters.readonly`. A unit test enforces this.
2. **Minimal dependencies.** Runtime: the MCP SDK and `zod`. Use Node built-ins for crypto, HTTP and files.
3. **No secrets**, ever, in code, tests, issues or commits. Tests generate throwaway keys and use a mocked `fetch`.
4. **Check the docs first** before writing API code (Search Console API, Google OAuth, MCP SDK); do not write endpoints or parameters from memory.
5. English for code, docs and commits.

## Workflow

```bash
npm ci
npm test       # builds, then runs test/*.test.mjs with node:test
```

Open a pull request with a short description and tests for the change. CI runs on Ubuntu, macOS and Windows.

Child processes use `execFile`/`spawn` with argument arrays, never shell strings.
