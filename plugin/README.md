# Cursor (ACP)

Run agents on Cursor's CLI, paid for by your own Cursor plan, with every model
it offers. No API key.

## Before you start

On each computer, install Cursor's CLI:

```sh
curl https://cursor.com/install -fsS | bash
```

Then sign in once: Settings → Agent setup → **Cursor (ACP)** → **Sign in to
Cursor**. Or run `cursor-agent login` in a terminal.

## Settings

- **Model, Thinking:** every model Cursor offers you, and each one's thinking
  levels. A new model keeps the nearest thinking level.
- **Context, Fast:** for models that offer them, the larger context window and
  Cursor's Fast mode.
- **Instructions:** what the agent does.
- **Workspace:** the folder Cursor works in.
- **Sessions:** one Cursor session per thread, or per channel.
- **Permissions:** *Bypass* runs every tool without asking. *Auto* lets
  Cursor's reviewer decide. *Plan* only posts a plan.

The plugin keeps Cursor's settings for agents in `~/.cursor/buzz-acp`, so
agents never change your terminal's model, and keeps the MCP servers in your
`~/.cursor/mcp.json` out of agent sessions.

More: [github.com/pyus13/buzz-cursor-acp](https://github.com/pyus13/buzz-cursor-acp)
