# macOS: install and connect

## Install and sign in

1. Install a supported Node.js LTS (Node 18 minimum) from the [official Node.js download page](https://nodejs.org/en/download). Select the macOS `.pkg` for Apple Silicon (`arm64`) or Intel (`x64`) if using the installer. Reopen Terminal and run `node --version`, `npm --version`, and `npx --version`.
2. In your working folder, run `npx @sensaiio/gsc auth login`. The app opens the Google consent page in your default browser. If that fails, use the displayed link on this Mac, or run `npx @sensaiio/gsc auth login --no-browser` and follow the [headless instructions](../../README.md#headless-and-server-use).
3. Login saves only the token. Optionally run `npx @sensaiio/gsc check` to verify property access.
4. When you want data files, run `npx @sensaiio/gsc export` separately. It writes the three CSVs and `data/gsc-meta.json` under your current directory. `check` and `export` both support `--demo` for offline use. CSVs are UTF-8 with LF line endings on every OS.
4. Use `npx @sensaiio/gsc auth status` to verify access or `npx @sensaiio/gsc auth logout` to revoke and remove the saved login. OAuth uses `~/.config/sensai/gsc-token.json`. Never open or share it; deny agent filesystem tools read access to that folder while letting the MCP server use it.

## One-command install

```bash
npx -y @sensaiio/gsc install
```

This signs you in if you aren't signed in yet. Then it adds the `gsc` server to the clients it finds: Claude Code and Codex through their CLIs, and the others through their config files. It asks before changing anything, backs up each file it changes, and never replaces an existing `gsc` entry. Use `--dry-run` to preview the changes, `--yes` to skip the question, and `uninstall` to remove the entries. Config files on this OS: Claude Desktop `~/Library/Application Support/Claude/claude_desktop_config.json`, Cursor `~/.cursor/mcp.json`, VS Code `~/Library/Application Support/Code/User/mcp.json`, Windsurf `~/.codeium/windsurf/mcp_config.json`, Codex `~/.codex/config.toml`. See [one-command install](../../README.md#one-command-install) for every flag.

## Connect your client

Run login as the same account that runs the client. The server uses stdio. Reload or fully quit and reopen the client after configuration.

- [Claude Code](https://code.claude.com/docs/en/mcp): `claude mcp add --transport stdio gsc -- npx -y @sensaiio/gsc`. Check with `claude mcp get gsc`.
- [Codex](https://developers.openai.com/codex/mcp): `codex mcp add gsc -- npx -y @sensaiio/gsc`. Check with `codex mcp list`. This adds `[mcp_servers.gsc]` to `~/.codex/config.toml`.
- [Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers): Settings → Developer → Edit Config (`~/Library/Application Support/Claude/claude_desktop_config.json`). [Cursor](https://cursor.com/docs/context/mcp): `.cursor/mcp.json` in the project or `~/.cursor/mcp.json`. Merge this entry into `mcpServers`:

```json
{"mcpServers":{"gsc":{"command":"npx","args":["-y","@sensaiio/gsc"]}}}
```

- [VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration): `.vscode/mcp.json`, or run **MCP: Open User Configuration**. Merge into `servers`:

```json
{"servers":{"gsc":{"type":"stdio","command":"npx","args":["-y","@sensaiio/gsc"]}}}
```

Use [the CLI reference](../../README.md#cli-reference) for JSON querying and inspection without an MCP client, or see the [read-only API coverage](../api-coverage.md).

To persist an MCP property default, place `gsc-default-property.json` in `~/.config/sensai` (or your `SENSAI_GSC_CONFIG_DIR` override). See [default precedence](../../README.md#auth_status). Use [`analyze_export`](../../README.md#analyze_export) in MCP-only clients instead of copying CSVs elsewhere.

For AI Overviews / AI Mode traffic, use `npx @sensaiio/gsc query --property sc-domain:example.com --scope generativeAi` or the [MCP examples for AI traffic and social profiles](../agents.md#ai-feature-traffic-and-platform-properties).

## Agent Skills

Run `npx @sensaiio/gsc skills install` to copy the bundled skills to `~/.claude/skills` and `~/.agents/skills` for Claude Code and Codex. Restart the agent afterwards. See [Install the Agent Skills](../skills.md) for options, the Claude Code plugin and manual install.

## Update

The `gsc` entry runs `npx -y @sensaiio/gsc` with no version pin, so fully quitting the client (⌘Q) and reopening it picks up the latest npm release. Your Google login and client configs stay; there's nothing to reinstall. Check versions with `npx -y @sensaiio/gsc --version` and `npm view @sensaiio/gsc version`.

If the agent still runs an old version: update or remove a global install (`npm ls -g @sensaiio/gsc`, then `npm i -g @sensaiio/gsc@latest` or `npm uninstall -g @sensaiio/gsc`), remove a version pin such as `@sensaiio/gsc@0.6.0` from the client's MCP config, or clear the npx cache. To clear it, quit the agent, run `npm cache npx ls` and `npm cache npx rm <key>` for the `@sensaiio/gsc` entries (npm 11), or delete `~/.npm/_npx`, then reopen the agent. `npm cache clean --force` doesn't clear `_npx` on npm 11. Run `npx -y @sensaiio/gsc@latest skills install` to refresh installed skills. Details: [Updating](../../README.md#updating).

## Troubleshoot

- **GUI client cannot find Node:** `command -v node` and `command -v npx` in Terminal show the paths. The app launched from Finder may not inherit your shell's `PATH`, especially with a Node version manager. Use the paths from a system-wide Node install, or give the client an `env.PATH` containing the directory with both `node` and `npx` as well as normal system directories.
- **Loopback page doesn't open:** keep the login terminal open. Try `--no-browser` and paste the redirect only into that terminal. Use an approved corporate proxy/CA setup; do not disable TLS validation. For npm failures see [npm proxy configuration](https://docs.npmjs.com/cli/using-npm/config#https-proxy); Google endpoints must also be reachable from the server.
- **Exports not in your project:** use the MCP result's `working_directory` to find them. Choose an `out` inside it; don't copy the files out to work around client sandboxing.
