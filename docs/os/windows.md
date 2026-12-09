# Windows: install and connect

## Install and sign in

1. Install a supported Node.js LTS (Node 18 minimum) using the [official Windows `.msi`](https://nodejs.org/en/download) for x64 or ARM64. Reopen PowerShell or Command Prompt and check `node --version`, `npm.cmd --version`, and `npx.cmd --version`.
2. In your working folder, run `npx.cmd @sensaiio/gsc auth login`. The app opens Google consent in the default browser. If needed, use `npx.cmd @sensaiio/gsc auth login --no-browser` and follow the [headless instructions](../../README.md#headless-and-server-use).
3. Login saves only the token. Optionally run `npx.cmd @sensaiio/gsc check` to verify property access.
4. When you want data files, run `npx.cmd @sensaiio/gsc export` separately. It writes the three CSVs and `data\gsc-meta.json` under your current directory. `check` and `export` both support `--demo` for offline use. CSVs are UTF-8 with LF line endings, including on Windows.
4. Use `npx.cmd @sensaiio/gsc auth status` to verify access or `npx.cmd @sensaiio/gsc auth logout` to revoke and remove the saved login. The login file is `%USERPROFILE%\.config\sensai\gsc-token.json` (`$env:USERPROFILE` in PowerShell). Never open or share it; deny agent filesystem tools read access to that folder while letting the MCP server use it.

## One-command install

```bash
npx -y @sensaiio/gsc install
```

In PowerShell, if script execution is disabled, use `npx.cmd -y @sensaiio/gsc install`.

This signs you in if you aren't signed in yet. Then it adds the `gsc` server to the clients it finds: Claude Code and Codex through their CLIs, and the others through their config files. It asks before changing anything, backs up each file it changes, and never replaces an existing `gsc` entry. Use `--dry-run` to preview the changes, `--yes` to skip the question, and `uninstall` to remove the entries. In WSL, run it inside the distro for clients that run there. Config files on this OS: Claude Desktop `%APPDATA%\Claude\claude_desktop_config.json`, Cursor `%USERPROFILE%\.cursor\mcp.json`, VS Code `%APPDATA%\Code\User\mcp.json`, Windsurf `%USERPROFILE%\.codeium\windsurf\mcp_config.json`, Codex `%USERPROFILE%\.codex\config.toml`. Every entry uses the `cmd /c npx -y @sensaiio/gsc` wrapper, and Claude Code gets `--transport stdio`. The Microsoft Store build of Claude Desktop keeps its config in a different folder, so add the entry there by hand. See [one-command install](../../README.md#one-command-install) for every flag.

## Connect native Windows clients

`npx` is a batch shim on Windows. The commands below use Microsoft's [`cmd /c`](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/cmd) to start it for stdio clients rather than requiring PowerShell script execution. Run login as the same Windows account first.

- [Claude Code](https://code.claude.com/docs/en/mcp): `claude mcp add --transport stdio gsc -- cmd /c npx -y @sensaiio/gsc`. Check with `claude mcp get gsc`.
- [Codex](https://developers.openai.com/codex/mcp): `codex mcp add gsc -- cmd /c npx -y @sensaiio/gsc`. Check with `codex mcp list`. For manual configuration under `[mcp_servers.gsc]` in `%USERPROFILE%\.codex\config.toml`, set `command = "cmd"` and `args = ["/c", "npx", "-y", "@sensaiio/gsc"]`.
- [Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers): Settings → Developer → Edit Config (`%APPDATA%\Claude\claude_desktop_config.json`). [Cursor](https://cursor.com/docs/context/mcp): `.cursor/mcp.json` in the project or `%USERPROFILE%\.cursor\mcp.json`. Merge this entry into `mcpServers`:

```json
{"mcpServers":{"gsc":{"command":"cmd","args":["/c","npx","-y","@sensaiio/gsc"]}}}
```

- [VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration): `.vscode/mcp.json`, or run **MCP: Open User Configuration**. Merge into `servers`:

```json
{"servers":{"gsc":{"type":"stdio","command":"cmd","args":["/c","npx","-y","@sensaiio/gsc"]}}}
```

Reload or fully quit and restart the client. Use [the CLI reference](../../README.md#cli-reference) for JSON querying and inspection without an MCP client, or see the [read-only API coverage](../api-coverage.md).

To persist an MCP property default, place `gsc-default-property.json` in `%USERPROFILE%\.config\sensai` (or your `SENSAI_GSC_CONFIG_DIR` override) for a native Windows server. A WSL server uses its Linux home. See [default precedence](../../README.md#auth_status). Pass the path returned by the server directly to [`analyze_export`](../../README.md#analyze_export), including when it uses Windows separators.

For AI Overviews / AI Mode traffic, run `npx @sensaiio/gsc query --property sc-domain:example.com --scope generativeAi` in PowerShell, CMD or WSL, or see the [MCP examples for AI traffic and social profiles](../agents.md#ai-feature-traffic-and-platform-properties).

## Agent Skills

Run `npx @sensaiio/gsc skills install` to copy the bundled skills to `%USERPROFILE%\.claude\skills` and `%USERPROFILE%\.agents\skills` for Claude Code and Codex. In WSL, run it inside WSL for agents that run there. Restart the agent afterwards. See [Install the Agent Skills](../skills.md) for options, the Claude Code plugin and manual install.

## Update

The `gsc` entry runs `cmd /c npx -y @sensaiio/gsc` with no version pin, so fully quitting the client (including from the system tray) and reopening it picks up the latest npm release. Your Google login and client configs stay; there's nothing to reinstall. Check versions with `npx -y @sensaiio/gsc --version` and `npm view @sensaiio/gsc version` (in PowerShell, `npx.cmd` if scripts are blocked).

If the agent still runs an old version: update or remove a global install (`npm ls -g @sensaiio/gsc`, then `npm i -g @sensaiio/gsc@latest` or `npm uninstall -g @sensaiio/gsc`), remove a version pin such as `@sensaiio/gsc@0.6.0` from the client's MCP config, or clear the npx cache. To clear it, quit the agent, run `npm cache npx ls` and `npm cache npx rm <key>` for the `@sensaiio/gsc` entries (npm 11), or delete `%LocalAppData%\npm-cache\_npx` (`npm config get cache` shows the folder), then reopen the agent. `npm cache clean --force` doesn't clear `_npx` on npm 11. Under WSL, do this inside the distro (`~/.npm/_npx`). Run `npx -y @sensaiio/gsc@latest skills install` to refresh installed skills. Details: [Updating](../../README.md#updating).

## Troubleshoot

- **Command not found:** run `where.exe node` and `where.exe npx` in the same Windows account. Add the Node install directory to `Path` (System Properties → Environment Variables) if needed and restart the client. If the client cannot find `cmd`, use its absolute location; double backslashes in JSON.
- **PowerShell says script execution is disabled:** use `npx.cmd` rather than `npx`. Use the `cmd` wrapper in MCP configuration. Do not weaken the machine's execution policy.
- **Corporate proxy or TLS errors:** use your organization's proxy and trusted CA rather than disabling TLS validation. See [npm proxy configuration](https://docs.npmjs.com/cli/using-npm/config#https-proxy); Google endpoints must also be reachable.
- **Permissions warning on a service-account key:** the package does not check Windows ACLs. Use Windows file Properties → Security or [`icacls`](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/icacls) to ensure only the intended account can read the key; keep it outside your project.
- **Wrong export folder:** check `working_directory` in the MCP result. To use an absolute path for MCP `out`, it must stay in that directory. Use JSON-escaped backslashes or forward slashes; do not copy exported files out to work around client sandboxing.

## WSL

If the client runs inside [WSL](https://learn.microsoft.com/en-us/windows/wsl/install), follow the [Linux setup](linux.md), install Node **inside** the distro, and use the Linux `npx` configuration (not `cmd`). Its saved login is in the Linux home, not `%USERPROFILE%`. If the distro cannot start a browser or Windows cannot reach the WSL loopback redirect, use `--no-browser`, open the printed link in Windows, and paste the full redirect URL into the WSL terminal. For a native Windows client, prefer the native setup above. In a VS Code WSL window, configure the remote server in the distro when it is meant to run there.
