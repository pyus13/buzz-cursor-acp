// What this harness is called, and the fixed values it runs with.

export const TYPE_ID = "cursor-acp";
export const TITLE = "Cursor (ACP)";
/** The plugin id, used when the host does not say which plugin owns a call. */
export const PLUGIN_ID = "local.cursor-acp";
/** The `host.processes` entry in manifest.json: Cursor's CLI serving the
 * Agent Client Protocol (`cursor-agent acp`). Each conversation runs in a
 * process of its own: Cursor applies a model change to every session in a
 * process, so conversations on other models can't share one. */
export const PROCESS = "cursor-agent";
/** The `host.commands` entries: `cursor-agent status` (who is signed in) and
 * `cursor-agent logout` (so another account can sign in). */
export const STATUS_COMMAND = "status";
export const LOGOUT_COMMAND = "logout";
/** How a computer gets Cursor's CLI (Cursor's installer, into ~/.local/bin). */
export const INSTALL_COMMAND = "curl https://cursor.com/install -fsS | bash";

/** Cursor's only ACP sign-in: the Cursor account the CLI is signed in with,
 * or a sign-in in the browser when there is none. */
export const CURSOR_LOGIN = "cursor_login";

/** Permission modes, with Buzz's ids (as Buzz's Claude has them, so a
 * setting carries between the two), how Buzz describes each, and the
 * Cursor mode it runs in. Buzz has no one to ask in the middle of a turn,
 * so a tool Cursor asks about is allowed once, except in Plan. */
export const MODES = Object.freeze([
  ["bypassPermissions", "Bypass permissions", "Cursor runs every tool without asking.", "agent"],
  ["auto", "Auto", "Cursor decides which actions need care; Buzz allows what it asks.", "agent"],
  ["acceptEdits", "Accept edits", "Edits files without asking; Buzz allows other tools.", "agent"],
  ["plan", "Plan", "Cursor plans and posts the plan; it changes nothing.", "plan"],
]);
/** The Cursor mode for a Buzz permission mode. */
export const agentMode = (mode) => MODES.find(([id]) => id === mode)?.[3] ?? "agent";

export const SCOPES = Object.freeze([
  ["thread", "One session per thread"],
  ["channel", "One session per channel"],
]);

/** Cursor's environment, over Buzz's own. Removed: each variable that would
 * make it use an API key or another token instead of the person's own
 * Cursor sign-in. */
export const ADAPTER_ENV = Object.freeze({
  CURSOR_API_KEY: null,
  CURSOR_AUTH_TOKEN: null,
  NO_COLOR: "1",
});

/** How long Cursor may take to start, open a session or change one. */
export const START_TIMEOUT_MS = 120_000;
/** How long signing in in the browser may take. */
export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
/** An idle conversation stops its Cursor process and MCP server after this
 * long, as Buzz's own ACP sessions do; its next turn resumes the session. */
export const IDLE_MS = 15 * 60_000;
/** Cursor processes kept open at once across all agents, one per
 * conversation. Each takes about 300 MB and one of the 64 loopback MCP
 * servers Buzz allows all plugins together; past this, the least recently
 * used idle one stops first. */
export const MAX_LIVE_SESSIONS = 8;
/** Cursor's last words kept for an error message. */
export const STDERR_LIMIT = 4_000;
/** Conversations whose sessions are remembered per agent, newest first. */
export const SAVED_CONVERSATIONS = 200;
/** Turns of a conversation's transcript kept, newest last. */
export const TRANSCRIPT_TURNS = 40;
/** Usage kept per agent: sessions, and model requests in each. */
export const USAGE_SESSIONS = 200;
export const USAGE_OBSERVATIONS = 1_000;
