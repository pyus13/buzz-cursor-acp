# Changelog

## 1.1.0

- **Context and Fast in Settings.** Every model with a larger context window
  (1M on most) or Cursor's Fast mode now offers them, below Thinking.
  Default keeps the model's own: 300K context on most, and Cursor's Fast
  default. Each turn's transcript says which it ran with.
- **Sessions keep going when instructions or memory change,** as in Buzz's
  Claude. The session carries on with its history, and its next message
  brings the new instructions. Before, other instructions started a new
  session and lost the conversation's context. Another workspace or session
  scope still starts a new one.
- **Agent setup shows the account at once,** from Cursor's saved settings,
  instead of waiting on `cursor-agent status`, which can take longer than
  Buzz lets a command run on a busy computer.
- **Hooks can tell agents apart.** Cursor runs your own Cursor and Claude Code
  hooks on every tool call an agent makes. Agent processes now set
  `BUZZ_CURSOR_AGENT=1`, so a hook meant for your own sessions, such as a
  status or notification hook, can exit at once for agents.

## 1.0.1

- **A turn Cursor goes silent in now ends.** Cursor's CLI can stop mid-turn
  without an error, which left the conversation busy for good: every message
  after it was steered into the dead turn and got no answer. A turn with no
  word from Cursor for 10 minutes (60 while a tool such as a build runs) is
  now ended and reported, and the next message carries on in the same
  session. Watch and timer turns too.
- **Your own MCP servers stay out of agent sessions.** Cursor loaded every
  server in `~/.cursor/mcp.json` into each agent process, starting them and
  sending all their tools with every model request. Each request is now
  1 to 2 seconds faster, and agents use Buzz's tools. Your own Cursor setup
  is unchanged: the plugin keeps Cursor's data for agents in
  `~/.cursor/buzz-acp` and lists your servers as disabled there.

## 1.0.0

The first release: Buzz agents on Cursor's CLI, run as an Agent Client
Protocol server (`cursor-agent acp`) with your own Cursor sign-in.

- **Every model Cursor offers you,** each with its own **thinking levels**.
  Cursor's effort, reasoning and on/off thinking options are one Thinking
  scale, and a new model keeps the nearest level: Max on a model that tops
  out at Extra high runs at Extra high.
- **Works like Buzz's Claude:** a message sent mid-turn is steered into the
  running turn, Stop cancels it, sessions reload after a restart, and Buzz's
  system prompt and memory start each session. Compact asks the session for
  a summary and starts a new session from it.
- **One Cursor process per conversation,** as Cursor applies a model change
  to every session in a process. An idle one stops after 15 minutes, and at
  most 8 run at once.
- **Permissions:** Bypass runs every command (`--force`), Auto uses Cursor's
  reviewer (`--auto-review`), Accept edits allows what Cursor asks, and Plan
  declines anything that would change a file or run a command.
- **Its own Cursor settings,** in `~/.cursor/buzz-acp`, so agents never change
  your terminal's model. The sign-in is shared.
- **Settings → Agent setup** shows the account and team you're signed in as,
  signs in, and **Switch account** signs in with another one.
- **Activity and usage:** each conversation's transcript in Buzz's own view,
  and each turn as a model request in Buzz's usage views. Cursor's ACP server
  reports no token counts, so they show as unknown.
- **A turn Cursor's lost connection leaves hanging** (`RetriableError:
  WritableIterable is closed`) is cancelled after a minute and reported.
