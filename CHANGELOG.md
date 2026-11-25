# Changelog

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
