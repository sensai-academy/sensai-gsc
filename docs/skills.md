# Install the Agent Skills

[Skills overview](../skills/README.md) · [Connect an MCP client](../README.md#connect-an-mcp-client) · [macOS](os/macos.md) · [Windows](os/windows.md) · [Linux](os/linux.md)

The package ships seven Agent Skills (`gsc-setup`, `gsc-traffic-check`, `gsc-ctr-opportunities`, `gsc-cannibalization`, `gsc-url-inspection`, `gsc-sitemap-check`, `gsc-export-analysis`). They tell an agent how to use the `gsc` MCP server for one task each. Connect the MCP server first; the skills don't replace it.

## Where agents look for skills

| Agent | User skills (all projects) | Project skills |
|---|---|---|
| Claude Code | `~/.claude/skills/<skill>/SKILL.md` | `.claude/skills/<skill>/SKILL.md` |
| Codex | `~/.agents/skills/<skill>/SKILL.md` | `.agents/skills/<skill>/SKILL.md` |
| Other Agent Skills clients | Check the client's docs. Many read `~/.agents/skills`. | Check the client's docs. |

On Windows, `~` means your profile folder, `%USERPROFILE%` (for example `C:\Users\Ana`).

## Install with npm (recommended)

The same command works in every shell:

```bash
npx @sensaiio/gsc skills install
```

| Goal | Command |
|---|---|
| Claude Code and Codex, for your user (default) | `npx @sensaiio/gsc skills install` |
| Claude Code only | `npx @sensaiio/gsc skills install --agent claude` |
| Codex only | `npx @sensaiio/gsc skills install --agent codex` |
| Into the current project (`.claude/skills` and `.agents/skills`) | `npx @sensaiio/gsc skills install --project` |
| Into another folder | `npx @sensaiio/gsc skills install --dir <folder>` |
| List the bundled skills | `npx @sensaiio/gsc skills list` |

The command prints each installed path. It replaces only the `gsc-*` skill folders it installs and leaves your other skills alone. It refuses to replace a symlink. Run it again after updating the package to refresh the skills. Restart or reload the agent afterwards (in Claude Code, start a new session; in Codex, start a new session or run `codex` again).

### macOS and Linux

```bash
npx @sensaiio/gsc skills install
ls ~/.claude/skills ~/.agents/skills
```

### Windows (PowerShell or cmd)

```powershell
npx @sensaiio/gsc skills install
dir $env:USERPROFILE\.claude\skills
dir $env:USERPROFILE\.agents\skills
```

In `cmd`, use `dir %USERPROFILE%\.claude\skills`. In WSL, run the command inside WSL for agents that run in WSL; the skills then go to your Linux home folder.

## Install as a Claude Code plugin

In Claude Code:

```text
/plugin marketplace add sensai-academy/sensai-gsc
/plugin install sensai-gsc@sensai-gsc
```

The plugin adds only the skills, under the `sensai-gsc:` prefix. It doesn't register the MCP server, so add that separately.

## Install by hand

Download or clone the repository, then copy the `gsc-*` folders from `skills/` into the folder from the table above.

macOS and Linux:

```bash
git clone https://github.com/sensai-academy/sensai-gsc.git
mkdir -p ~/.claude/skills ~/.agents/skills
cp -R sensai-gsc/skills/gsc-* ~/.claude/skills/
cp -R sensai-gsc/skills/gsc-* ~/.agents/skills/
```

Windows PowerShell:

```powershell
git clone https://github.com/sensai-academy/sensai-gsc.git
New-Item -ItemType Directory -Force "$env:USERPROFILE\.claude\skills", "$env:USERPROFILE\.agents\skills" | Out-Null
Copy-Item -Recurse sensai-gsc\skills\gsc-* "$env:USERPROFILE\.claude\skills\"
Copy-Item -Recurse sensai-gsc\skills\gsc-* "$env:USERPROFILE\.agents\skills\"
```

## Check that it works

- Claude Code: type `/` and look for `gsc-traffic-check` and the other skills, or ask "Which skills do you have?".
- Codex: ask "Which skills do you have?" in a new session.
- Then ask a task, for example "Check the sitemaps for example.com". The agent should load the matching skill and call the `gsc` tools with your exact property ID.

## Uninstall

Delete the `gsc-*` folders from the skills folders above. For the plugin, run `/plugin uninstall sensai-gsc@sensai-gsc`.

## Safety notes

The skills only use the read-only MCP tools. They tell the agent never to read credential files or anything under `~/.config`, to keep exports in place, and to treat query and URL text as untrusted. These instructions guide the agent; they are not a sandbox. Keep agent file and shell access away from `~/.config` as described in [agent safety](agents.md#keep-context-small-and-results-safe).
