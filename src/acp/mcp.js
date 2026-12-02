// Keeps the person's own MCP servers out of agent sessions. Cursor loads
// every server in ~/.cursor/mcp.json into each session, whatever its
// settings folder, so each agent process would connect to all of them and
// send all their tools with every model request: slower turns, a bigger
// context, and the person's accounts in the agent's hands. Buzz gives agents
// their own tools. Cursor skips the servers a workspace's `mcp-disabled.json`
// names, in its data folder (the plugin's own, CURSOR_DATA_DIR).

/** The `host.processes` entry that saves the list, into the plugin's own
 * folder only. */
export const SAVE_PROCESS = "save-mcp-disabled";
const USER_CONFIG = "~/.cursor/mcp.json";
/** Buzz's own server, which every session is given: never disabled. */
const BUZZ = "buzz";
const MAX_DEPTH = 64;

/** Cursor's name for a workspace's folder in its data folder. */
export const projectKey = (path) =>
  path
    .replace(/[^a-zA-Z0-9]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");

const exists = (host, path) => host.readFile(path).then(
  () => true,
  () => false,
);

/** The workspace Cursor keys its settings by: the git repository `cwd` is
 * in, else `cwd` itself. */
export async function projectRoot(host, cwd) {
  let dir = cwd.replace(/\/+$/, "") || "/";
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    // A repository's `.git` folder, or a worktree's `.git` file.
    if ((await exists(host, `${dir}/.git/HEAD`)) || (await exists(host, `${dir}/.git`))) return dir;
    const parent = dir.slice(0, dir.lastIndexOf("/")) || "/";
    if (parent === dir) break;
    dir = parent;
  }
  return cwd;
}

/** The server names in the person's ~/.cursor/mcp.json, sorted. */
export async function userServers(host) {
  let text;
  try {
    text = new TextDecoder().decode(await host.readFile(USER_CONFIG));
  } catch {
    return []; // No file: nothing to keep out.
  }
  try {
    const servers = JSON.parse(text)?.mcpServers;
    return servers && typeof servers === "object"
      ? Object.keys(servers)
          .filter((name) => name !== BUZZ)
          .sort()
      : [];
  } catch {
    return []; // Cursor can't read it either.
  }
}

/** Saves, once per workspace and list, the person's servers as disabled
 * for agents working in `cwd`. Best effort: should it fail, agents still
 * run, with the person's servers. */
export class QuietMcp {
  constructor() {
    this.saved = new Map();
  }

  async apply(host, cwd) {
    if (typeof host.readFile !== "function" || typeof host.spawn !== "function") return;
    try {
      const names = await userServers(host);
      const key = projectKey(await projectRoot(host, cwd));
      const content = `${JSON.stringify(names, null, 2)}\n`;
      if (!key || this.saved.get(key) === content) return;
      const saver = await host.spawn(SAVE_PROCESS, { args: [key] });
      await saver.end(content);
      if ((await saver.exited) !== 0) throw new Error("the list could not be saved");
      this.saved.set(key, content);
    } catch (error) {
      console.warn("cursor-acp: could not keep your own MCP servers out of agent sessions", error);
    }
  }
}
