<p align="center">
  <img src="plugin/icon.png" width="96" alt="">
</p>

<h1 align="center">Cursor (ACP) for Buzz</h1>

<p align="center">
  Run your <a href="https://github.com/block/buzz-app">Buzz</a> agents on <a href="https://cursor.com/cli">Cursor's CLI</a>, paid for by your own <b>Cursor plan</b>, with every model it offers. No API key.
</p>

---

This plugin runs Cursor's agent as an [Agent Client Protocol](https://agentclientprotocol.com)
server (`cursor-agent acp`), signed in with your Cursor account, so your agents use your plan and
every model Cursor gives you: Claude, GPT, Gemini, Grok, Composer and the rest.

## Quick start

1. **On your computer:** install Cursor's CLI.

   ```sh
   curl https://cursor.com/install -fsS | bash
   ```

2. **In Buzz:** Settings → Plugins → Manage plugins → **Add** → *Git or GitHub repository*

   | Field | Value |
   |---|---|
   | Repository | `pyus13/buzz-cursor-acp` |
   | Folder | `plugin` |

3. **Sign in:** Settings → Agent setup → **Cursor (ACP)** → **Sign in to Cursor**, and finish in
   your browser. Or run `cursor-agent login` in a terminal; both share the sign-in.

4. **Create an agent** with Harness **Cursor (ACP)** and mention it.

## What you get

- Mentions, wakes, watches and timers, with every Buzz tool and the agent's memory
- Model and thinking pickers with each model's own levels. A new model keeps the nearest level.
- Steering, Stop, New session and Compact
- Sessions that reload after a restart
- An Activity tab with each conversation's transcript, in Buzz's own transcript view
- Each turn in Buzz's usage views
- Settings → Agent setup shows the account and team you're signed in as, and **Switch account**
  moves to another one

## Settings

| Setting | What it does |
|---|---|
| **Model**, **Thinking** | Every model Cursor offers you, and each one's thinking levels. *Default* follows Settings → Agent setup, else Cursor's Auto. |
| **Context**, **Fast** | For models that offer them: the larger context window (1M on most), and Cursor's Fast mode. *Default* keeps the model's own. |
| **Instructions** | What the agent does. Starts each Cursor session, with Buzz's own instructions. |
| **Workspace** | The folder Cursor works in. Default `~/.buzz`. |
| **Sessions** | One Cursor session per thread, or per channel. |
| **Permissions** | *Bypass* runs every tool without asking (default). *Auto* lets Cursor's reviewer decide what needs care. *Accept edits* runs what Cursor's allowlist allows, and Buzz allows the rest. *Plan* only posts a plan and changes nothing. |

## Troubleshooting

| You see | Do this |
|---|---|
| *needs Cursor's CLI* | Run the install command above, then **Check again** in Settings → Agent setup. |
| *Sign in to Cursor* | Press **Sign in to Cursor** in Settings → Agent setup, or run `cursor-agent login`. |
| *Cursor stopped responding* | Cursor's CLI went silent mid-turn and the turn was ended. Mention the agent again; it carries on in the same session. |
| *Cursor lost its connection mid-turn* | Cursor's connection to its servers failed during the turn. Mention the agent again. |
| *could not finish: …* | The text after the colon is Cursor's own error, such as a used-up plan. |

<details>
<summary><b>Other ways to install</b></summary>

- **From a release:** *Add from URL* with the release's `cursor-acp-<version>.plugin.json` and its SHA-256 from `SHA256SUMS`.
- **From a folder:** clone this repository, then *Browse* to its `plugin` folder.
- **A fixed version:** put a release tag, like `v1.0.0`, in *Branch or tag*.

To update, open the plugin in Settings → Plugins and choose **Update**.

</details>

<details>
<summary><b>Develop</b></summary>

```sh
npm install
npm test           # unit, runtime and UI tests
npm run build      # src/ → plugin/plugin.js
npm run test:e2e   # real Cursor CLI and your sign-in, a few turns
npm run icons      # redraw the icons
npm run release    # dist/ for a GitHub release
```

`src/` is bundled into the one file Buzz loads, `plugin/plugin.js`, which is committed so
GitHub installs need no build. Edit `src/`, never the bundle.

| Path | Owns |
|---|---|
| `src/index.js` | What the plugin registers with Buzz |
| `src/config.js` | Agent settings, sync and harness changes |
| `src/acp/` | The `cursor-agent acp` process and protocol |
| `src/runtime/` | Agents, conversations, sessions, models, defaults, transcripts, usage |
| `src/ui/` | Views built from Buzz's own components |
| `tools/icon/` | Icon sources |

`E2E_TRACE=/tmp/acp.log npm run test:e2e` records every ACP message, to see what a new
`cursor-agent` release changed. `E2E_MODEL` picks the model it runs on.

**Releasing:** bump `version` in `package.json`, add a `CHANGELOG.md` entry, then push a
`vX.Y.Z` tag. The Release workflow publishes it.

</details>

## How it works

- **One Cursor process per conversation.** Cursor applies a model change to every session in a
  process, so conversations on different models can't share one. A process takes about 300 MB:
  an idle one stops after 15 minutes, and at most 8 run at once. The next message reloads the
  session.
- **Its own Cursor settings.** Cursor saves each model change as its default, so the plugin gives
  Cursor its own settings folder, `~/.cursor/buzz-acp`, and agents never change your terminal's
  model. Your sign-in, in the system keychain, is shared. Cursor would load every server in your
  `~/.cursor/mcp.json` into each agent session, so the plugin lists them as disabled for agents
  (in `~/.cursor/buzz-acp/projects/`); agents use Buzz's tools. A project's `.cursor/` rules and
  `AGENTS.md` in the workspace still apply.
- **Silent turns end.** Cursor's CLI can stop mid-turn without an error. A turn with no word from
  Cursor for 10 minutes (60 while a tool runs) is ended and reported; the next message carries on.
- **Buzz's instructions start each session.** Cursor's ACP server can't add to its own system
  prompt, so Buzz's system prompt goes before a new session's first message, where it stays in
  the session's history. When the instructions or memory change, the session carries on, as in
  Buzz's Claude, and its next message brings the new ones.
- **Your hooks.** Cursor runs your own Cursor hooks (`~/.cursor/hooks.json`) and Claude Code hooks
  (`~/.claude/settings.json`) on every tool call an agent makes, which adds their run time to each
  step. Agent processes set `BUZZ_CURSOR_AGENT=1`, so a hook meant for your own sessions can skip
  agents by exiting at once when it's set:

  ```sh
  [ -n "$BUZZ_CURSOR_AGENT" ] && exit 0
  ```
- **Compact.** Cursor has no `/compact` over ACP: Compact asks the session for a summary, and the
  next message starts a new session from it. Cursor also summarizes by itself when its context
  fills.
- **Usage.** Cursor's ACP server reports no token counts, so Buzz's usage views count each turn
  as a model request, with its tokens unknown.
- **Questions and plans.** A question Cursor asks is skipped: the agent asks in the conversation
  instead. In Plan, Buzz declines anything that would change a file or run a command, and asks
  Cursor to post its plan.
- Buzz gives its saved agent environment variables only to its own harnesses, so they don't reach
  this one.
- macOS and Linux.

<sub>MIT License. Cursor is a trademark of Anysphere, Inc. Not affiliated with Anysphere or Block.</sub>
