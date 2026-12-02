// An agent's settings: how they are read, which of them sync, and which of
// them shape a session.
import { MODES } from "./constants.js";

export const DEFAULTS = Object.freeze({
  model: "",
  effort: "",
  mode: "bypassPermissions",
  instructions: "",
  workspace: "~/.buzz",
  scope: "thread",
  /** "" for the model's default context (300K on most), "max" for its
   * largest (1M on most). */
  context: "",
  /** "" for the model's default, "on" or "off" for Cursor's Fast. */
  fast: "",
});

const MODE_IDS = MODES.map(([id]) => id);

/** An agent's saved config with every field present and valid. */
export function readConfig(value) {
  const raw = value && typeof value === "object" ? value : {};
  const text = (key) => (typeof raw[key] === "string" ? raw[key] : DEFAULTS[key]);
  return {
    model: text("model").trim(),
    effort: text("effort").trim(),
    mode: MODE_IDS.includes(raw.mode) ? raw.mode : DEFAULTS.mode,
    instructions: text("instructions"),
    workspace: text("workspace").trim() || DEFAULTS.workspace,
    scope: raw.scope === "channel" ? "channel" : "thread",
    context: raw.context === "max" ? "max" : "",
    fast: raw.fast === "on" || raw.fast === "off" ? raw.fast : "",
  };
}

/** The settings that sync across devices (NIP-AP `buzz.agent.settings`), as
 * Buzz's own harnesses sync them. Instructions have their own synced artifact; the
 * workspace is a path on this device. */
export const SYNCED_SCHEMA = Object.freeze({
  model: "string",
  effort: "string",
  scope: ["thread", "channel"],
  mode: MODE_IDS,
  context: "string",
  fast: "string",
});

/** A config with its synced fields taken from `settings`. A field they leave
 * out keeps this device's value, so agents saved before this harness synced
 * its settings keep their choices until they are next saved. */
export function withSyncedSettings(config, settings) {
  const synced = Object.fromEntries(
    Object.keys(SYNCED_SCHEMA)
      .filter((name) => typeof settings?.[name] === "string")
      .map((name) => [name, settings[name]]),
  );
  return { ...config, ...synced };
}

/** What a Cursor session is created from: its workspace and scope. When it
 * changes, the conversation starts a new session. Instructions, memory,
 * model, thinking and permissions change in place, as in Buzz's Claude: the
 * session carries on with its history. */
export const sessionShape = (settings) =>
  JSON.stringify([settings.instructions, settings.workspace, settings.scope]);

/** Whether two saved shapes are the same session: instructions, the first
 * field, no longer count, so sessions saved before keep going. */
export function sameSession(a, b) {
  try {
    const [x, y] = [JSON.parse(a), JSON.parse(b)];
    return x[1] === y[1] && x[2] === y[2];
  } catch {
    return a === b;
  }
}

/** Instructions and workspace move with an agent that changes harness, as
 * between Buzz's own harnesses. */
export function carry(saved) {
  const { instructions, workspace } = readConfig(saved);
  return {
    ...(instructions.trim() && { instructions }),
    ...(workspace !== DEFAULTS.workspace && { workspace }),
  };
}

export const adopt = (carried, config) => ({
  ...config,
  instructions: carried.instructions ?? config.instructions,
  workspace: carried.workspace ?? config.workspace,
});

/** The rows a change of harness lists, with the same ids and keys as Buzz's
 * own harnesses so an unchanged choice is not listed. */
export function describeMigration(saved) {
  const { model, effort, scope, mode } = readConfig(saved);
  return [
    { id: "model", label: "Model", isOverride: Boolean(model) },
    { id: "thinking", label: "Thinking", isOverride: Boolean(effort) },
    { id: "sessions", label: "Sessions", isOverride: scope !== DEFAULTS.scope, unchangedKey: scope },
    { id: "permissions", label: "Permissions", isOverride: mode !== DEFAULTS.mode },
  ];
}
