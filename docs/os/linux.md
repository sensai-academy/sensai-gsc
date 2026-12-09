# Linux: install and connect

## Install and sign in

1. Install a supported Node.js LTS (Node 18 minimum) from your distribution if it provides a supported version, or follow the [official Node.js Linux download instructions](https://nodejs.org/en/download) for your architecture. Verify `node --version`, `npm --version`, and `npx --version` in a fresh shell. Install inside the distro when using [WSL](windows.md#wsl).
2. In your working folder, run `npx @sensaiio/gsc auth login`. On a desktop, the app uses `xdg-open` for Google consent. On headless Linux or if the browser fails, use `npx @sensaiio/gsc auth login --no-browser`; open the link in your own browser and paste the full loopback redirect URL back into the terminal. See [headless instructions](../../README.md#headless-and-server-use).
3. Login saves only the token. Optionally run `npx @sensaiio/gsc check` to verify property access.
4. When you want data files, run `npx @sensaiio/gsc export` separately. It writes the three CSVs and `data/gsc-meta.json` under your current directory. `check` and `export` both support `--demo` for offline use. CSVs are UTF-8 with LF line endings on every OS.
4. Use `npx @sensaiio/gsc auth status` to verify access or `npx @sensaiio/gsc auth logout` to revoke and remove the saved login. OAuth uses `~/.config/sensai/gsc-token.json`. Never open or share it; deny agent filesystem tools read access to that folder while letting the MCP server use it.

## One-command install

```bash
npx -y @sensaiio/gsc install
```

This signs you in if you aren't signed in yet. Then it adds the `gsc` server to the clients it finds: Claude Code and Codex through their CLIs, and the others through their config files. It asks before changing anything, backs up each file it changes, and never replaces an existing `gsc` entry. Use `--dry-run` to preview the changes, `--yes` to skip the question, and `uninstall` to remove the entries. On a remote host or in a container, run it where the MCP server runs. Config files on this OS: Claude Desktop `~/.config/Claude/claude_desktop_config.json` (community builds only, if that folder exists), Cursor `~/.cursor/mcp.json`, VS Code `~/.config/Code/User/mcp.json`, Windsurf `~/.codeium/windsurf/mcp_config.json`, Codex `~/.codex/config.toml`. `$XDG_CONFIG_HOME` replaces `~/.config` when set. See [one-command install](../../README.md#one-command-install) for every flag.

## Connect your client

Run login as the same user and on the same host as the MCP server. In a remote workspace or container, install Node and sign in there if the client launches the server there.

- [Claude Code](https://code.claude.com/docs/en/mcp): `claude mcp add --transport stdio gsc -- npx -y @sensaiio/gsc`. Check with `claude mcp get gsc`.
- [Codex](https://developers.openai.com/codex/mcp): `codex mcp add gsc -- npx -y @sensaiio/gsc`. Check with `codex mcp list`. This adds `[mcp_servers.gsc]` to `~/.codex/config.toml`.
- [Claude Desktop local-server JSON](https://modelcontextprotocol.io/docs/develop/connect-local-servers) (where the desktop client is available): edit the config from Settings → Developer. [Cursor](https://cursor.com/docs/context/mcp): `.cursor/mcp.json` in the project or `~/.cursor/mcp.json`. Merge this entry into `mcpServers`:

```json
{"mcpServers":{"gsc":{"command":"npx","args":["-y","@sensaiio/gsc"]}}}
```

- [VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration): `.vscode/mcp.json`, or run **MCP: Open User Configuration** (use the remote equivalent for remote setups). Merge into `servers`:

```json
{"servers":{"gsc":{"type":"stdio","command":"npx","args":["-y","@sensaiio/gsc"]}}}
```

Reload or fully quit and restart the client. Use [the CLI reference](../../README.md#cli-reference) for JSON querying and inspection without an MCP client, or see the [read-only API coverage](../api-coverage.md).

To persist an MCP property default, place `gsc-default-property.json` in `~/.config/sensai` (or your `SENSAI_GSC_CONFIG_DIR` override). See [default precedence](../../README.md#auth_status). Use [`analyze_export`](../../README.md#analyze_export) in MCP-only clients instead of copying CSVs elsewhere.

For AI Overviews / AI Mode traffic, use `npx @sensaiio/gsc query --property sc-domain:example.com --scope generativeAi` or the [MCP examples for AI traffic and social profiles](../agents.md#ai-feature-traffic-and-platform-properties).

## Agent Skills

Run `npx @sensaiio/gsc skills install` to copy the bundled skills to `~/.claude/skills` and `~/.agents/skills` for Claude Code and Codex. Restart the agent afterwards. See [Install the Agent Skills](../skills.md) for options, the Claude Code plugin and manual install.

## Update

The `gsc` entry runs `npx -y @sensaiio/gsc` with no version pin, so restarting the client picks up the latest npm release. Your Google login and client configs stay; there's nothing to reinstall. Check versions with `npx -y @sensaiio/gsc --version` and `npm view @sensaiio/gsc version`.

If the agent still runs an old version: update or remove a global install (`npm ls -g @sensaiio/gsc`, then `npm i -g @sensaiio/gsc@latest` or `npm uninstall -g @sensaiio/gsc`), remove a version pin such as `@sensaiio/gsc@0.6.0` from the client's MCP config, or clear the npx cache. To clear it, quit the agent, run `npm cache npx ls` and `npm cache npx rm <key>` for the `@sensaiio/gsc` entries (npm 11), or delete `~/.npm/_npx`, then reopen the agent. `npm cache clean --force` doesn't clear `_npx` on npm 11. Run `npx -y @sensaiio/gsc@latest skills install` to refresh installed skills. Details: [Updating](../../README.md#updating).

## Troubleshoot

- **MCP cannot find Node:** `command -v node` and `command -v npx` in the target shell show where they are. Add the directory containing both to the client's launch `PATH`, or install Node in a path visible to the client. Some clients do not source interactive shell startup files.
- **No desktop or browser:** use `--no-browser`. This also works from SSH or WSL without browser forwarding; paste the full redirect even if the browser says that the loopback page did not load. Do not send the redirect to an agent or chat.
- **Corporate proxy or TLS errors:** use your organization's proxy and trusted CA rather than disabling TLS validation. See [npm proxy configuration](https://docs.npmjs.com/cli/using-npm/config#https-proxy); Google endpoints must also be reachable.
- **Wrong export folder:** check `working_directory` in the MCP result. The user's project and the client's server working directory may differ; read the files where the server wrote them instead of copying them elsewhere.
