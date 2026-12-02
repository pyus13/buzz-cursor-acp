// Small, pure pieces of the Agent Client Protocol as Cursor's CLI speaks it.

const EVENT = "buzz-event";
const STEER = "new-message-arrived-while-you-were-working";
const STEER_NOTE =
  "Note: A new message arrived while you were working. Continue your in-progress work and incorporate the new message if it's relevant; if it's unrelated, you may briefly acknowledge it and carry on.";
const SYSTEM = "buzz-system-prompt";

/** Cursor's tool kinds, as Buzz shows them in a step. Buzz tools show by
 * their own names (`send`), as Buzz's Claude shows them. */
const KIND_LABELS = Object.freeze({
  read: "Read",
  edit: "Edit",
  delete: "Delete",
  move: "Move",
  search: "Search",
  execute: "Shell",
  think: "Thinking",
  fetch: "Fetch",
  switch_mode: "Plan",
});
const TARGET_LIMIT = 80;
/** Tool inputs that name what a step acts on, in the order they are tried. */
const STEP_TARGETS = ["path", "file_path", "target_file", "pattern", "glob", "query", "search_term", "url", "command"];
/** Kinds of tool that change something, which Plan never allows. */
const CHANGES = new Set(["edit", "delete", "move", "execute"]);
/** The option Cursor adds to a question it asks, to skip it. */
const SKIP_QUESTION = "__ask_question_skip__";
/** What Cursor writes into its reply when its connection to Cursor's servers
 * failed mid-turn; the turn may then never end by itself. */
const STREAM_FAILURE = /\bError: (RetriableError|ConnectError|WriteIterableClosedError)\b[^\n]*/;

/** A turn's prompt as a message steered into the running turn, as Buzz's own
 * Claude words it. */
export function steerPrompt(turn) {
  const open = `\n<${EVENT}>\n`;
  const close = `\n</${EVENT}>`;
  const once = (text) => turn.includes(text) && turn.indexOf(text) === turn.lastIndexOf(text);
  const steered =
    once(open) && once(close)
      ? turn.replace(open, `\n<${STEER}>\n`).replace(close, `\n</${STEER}>`)
      : `<${STEER}>\n${turn.trim()}\n</${STEER}>`;
  return `${steered}\n\n${STEER_NOTE}`;
}

/** The first prompt of a new session, with Buzz's system prompt before it:
 * Cursor's ACP server has no way to add to its own system prompt, so Buzz's
 * goes at the start of the session, where it stays in its history. */
export const withSystemPrompt = (text, system) =>
  system ? `<${SYSTEM}>\n${system.trim()}\n</${SYSTEM}>\n\n${text}` : text;

/** A prompt with Buzz's system prompt as it is now, when it changed since the
 * session last saw it (other instructions, memory or team): the session
 * carries on with its history, as Buzz's Claude resumes with a new one. */
export const withSystemUpdate = (text, system) =>
  `<${SYSTEM} updated="true">\nYour Buzz instructions changed. These replace the earlier ones in this session:\n\n${system.trim()}\n</${SYSTEM}>\n\n${text}`;

/** A short, stable fingerprint of a text, to tell whether it changed. */
export function fingerprint(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return `${text.length.toString(36)}.${hash.toString(36)}`;
}

/** A Buzz tool's own name (`send`), when the call is one. Cursor names an MCP
 * tool's server in its input (`providerIdentifier`) and its title
 * (`buzz: send`, or `buzz-send: send` when it asks to run it). */
export function buzzToolOf(call) {
  const input = call?.rawInput;
  if (input && typeof input === "object" && input.providerIdentifier === "buzz" && typeof input.toolName === "string")
    return input.toolName;
  const titled = /^buzz(?:-\w+)?: (\w+)$/.exec(typeof call?.title === "string" ? call.title : "")?.[1];
  return titled || undefined;
}

/** The tool a call runs, by name: a Buzz tool's own, else Cursor's kind. */
export const toolNameOf = (call) => buzzToolOf(call) ?? (typeof call?.kind === "string" ? call.kind : undefined);

const short = (text) => {
  const line = String(text).split("\n")[0].trim().replace(/^`(.*)`$/, "$1");
  const tail = line.startsWith("/") ? line.split("/").at(-1) || line : line;
  return tail.length > TARGET_LIMIT ? `${tail.slice(0, TARGET_LIMIT - 1)}…` : tail;
};

/** A `session/update` as the activity step Buzz shows, if it is one. Cursor
 * announces a tool by its kind, then names it in the update that follows. */
export function stepOf(update) {
  switch (update?.sessionUpdate) {
    case "tool_call":
    case "tool_call_update": {
      const input = update.rawInput && typeof update.rawInput === "object" ? update.rawInput : {};
      // Of a call's updates, only the one that names it is a step; an MCP
      // tool is named only then.
      if (update.sessionUpdate === "tool_call_update" && !Object.keys(input).length) return undefined;
      const buzz = buzzToolOf(update);
      if (buzz) return { tool: buzz };
      if (!KIND_LABELS[update.kind] && !Object.keys(input).length) return undefined;
      const tool = KIND_LABELS[update.kind] ?? "Tool";
      const target = STEP_TARGETS.map((key) => input[key]).find((value) => typeof value === "string" && value);
      return target ? { tool, target: short(target) } : { tool };
    }
    case "agent_thought_chunk":
      return { tool: "Thinking" };
    case "agent_message_chunk":
      return { tool: "Writing reply" };
    default:
      return undefined;
  }
}

/** The kind of a tool call, kept from its first announcement: Cursor's later
 * updates of it leave the kind out. */
export function withKind(update, kinds) {
  const id = update?.toolCallId;
  if (typeof id !== "string") return update;
  if (update.sessionUpdate === "tool_call" && typeof update.kind === "string") kinds.set(id, update.kind);
  return update.kind === undefined && kinds.has(id) ? { ...update, kind: kinds.get(id) } : update;
}

/** Cursor's own error text in a reply chunk, if it is one. */
export function streamFailureOf(update) {
  if (update?.sessionUpdate !== "agent_message_chunk") return undefined;
  const text = update.content?.type === "text" ? update.content.text : "";
  return STREAM_FAILURE.exec(text ?? "")?.[0]?.replace(/^Error: /, "");
}

/** The answer to `session/request_permission`. Buzz has no one to ask in the
 * middle of a turn, so the agent's permission mode, the owner's choice,
 * decides: in Plan, anything that would change something is declined, so
 * the plan stands and nothing changes; otherwise each tool is allowed once,
 * never "always", which would write a lasting rule into Cursor's settings.
 * A question Cursor asks is skipped: the agent asks in the conversation. A
 * prompt with no such option is cancelled. */
export function permissionAnswer(params, mode) {
  const options = (Array.isArray(params?.options) ? params.options : []).filter(
    (option) => typeof option?.optionId === "string",
  );
  const select = (option) =>
    option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
  const skip = options.find((option) => option.optionId === SKIP_QUESTION);
  if (skip) return select(skip);
  const call = params?.toolCall;
  if (mode === "plan" && !buzzToolOf(call) && CHANGES.has(call?.kind))
    return select(options.find((option) => String(option.kind).startsWith("reject")));
  return select(options.find((option) => option.kind === "allow_once"));
}

/** Whether a permission answer declined a tool (not a skipped question). */
export const declinedBy = (params, result) => {
  const chosen = (params?.options ?? []).find((option) => option?.optionId === result?.outcome?.optionId);
  return chosen?.optionId !== SKIP_QUESTION && String(chosen?.kind ?? "").startsWith("reject");
};

/** Every choice of a select config option, groups flattened. */
export const choicesOf = (options = []) =>
  (Array.isArray(options) ? options : []).flatMap((option) =>
    Array.isArray(option?.options)
      ? choicesOf(option.options)
      : typeof option?.value === "string"
        ? [{ value: option.value, name: option.name || option.value, description: option.description }]
        : [],
  );

/** A session's config option for `category` (`model`, `mode`), by its
 * category, else its id. */
export const optionOf = (configOptions, category) =>
  Array.isArray(configOptions)
    ? (configOptions.find((option) => option?.category === category) ?? configOptions.find((option) => option?.id === category))
    : undefined;

// --- thinking

/** How much each thinking level thinks, to move a level to the nearest one
 * another model has. */
const RANK = Object.freeze({ none: 0, off: 0, minimal: 1, low: 2, medium: 3, high: 4, on: 4, xhigh: 5, max: 6 });
/** A level's Buzz id: Cursor calls Extra high `extra-high` on some models. */
const levelId = (value) => (value === "extra-high" ? "xhigh" : value);
const isSwitch = (option) => {
  const values = choicesOf(option?.options).map((choice) => choice.value).sort();
  return values.length === 2 && values[0] === "false" && values[1] === "true";
};

/** The thinking levels a model takes, from its `thought_level` options, as one
 * scale: Cursor gives some models an effort, some an on/off switch, and some
 * both (then Off turns thinking off, and each effort turns it on). Each level
 * says the option values that choose it. `current` is the level the options
 * are on now. */
export function thinkingOf(configOptions) {
  const options = (Array.isArray(configOptions) ? configOptions : []).filter((option) => option?.category === "thought_level");
  const toggle = options.find(isSwitch);
  const scale = options.find((option) => option !== toggle);
  const efforts = choicesOf(scale?.options).map((choice) => ({
    id: levelId(choice.value),
    set: { ...(toggle ? { [toggle.id]: "true" } : {}), [scale.id]: choice.value },
  }));
  const levels = toggle
    ? [{ id: "off", set: { [toggle.id]: "false" } }, ...(efforts.length ? efforts : [{ id: "on", set: { [toggle.id]: "true" } }])]
    : efforts;
  const current =
    toggle?.currentValue === "false"
      ? "off"
      : scale
        ? levelId(scale.currentValue)
        : toggle?.currentValue === "true"
          ? "on"
          : undefined;
  return { levels, current: levels.some((level) => level.id === current) ? current : undefined };
}

/** `wanted` if a model has it, else its nearest level by how much each
 * thinks (the lower of two as near), so a level moves with a model change. */
export function nearestLevel(levels, wanted) {
  if (!wanted || !levels.length) return undefined;
  const exact = levels.find((level) => level.id === wanted);
  if (exact) return exact;
  const rank = RANK[wanted];
  if (rank === undefined) return undefined;
  return levels
    .filter((level) => RANK[level.id] !== undefined)
    .reduce(
      (best, level) =>
        !best || Math.abs(RANK[level.id] - rank) < Math.abs(RANK[best.id] - rank) ? level : best,
      undefined,
    );
}

// --- context and Fast

const tokens = (value) => {
  const found = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(String(value).trim());
  if (!found) return 0;
  return Number(found[1]) * (found[2]?.toLowerCase() === "m" ? 1_000_000 : found[2] ? 1_000 : 1);
};

/** A model's context and Fast options, from its config options: each with
 * the option id, its values and the one it starts on. `context.max` is its
 * largest window. */
export function extrasOf(configOptions) {
  const options = Array.isArray(configOptions) ? configOptions : [];
  const find = (id) => options.find((option) => option?.id === id && option.category !== "thought_level");
  const context = find("context");
  const fast = find("fast");
  const values = (option) => choicesOf(option?.options).map((choice) => choice.value);
  const sizes = values(context).filter((value) => tokens(value) > 0);
  return {
    ...(sizes.length > 1
      ? {
          context: {
            id: context.id,
            values: sizes,
            current: context.currentValue,
            max: sizes.reduce((best, value) => (tokens(value) > tokens(best) ? value : best)),
          },
        }
      : {}),
    ...(fast && values(fast).includes("true") && values(fast).includes("false")
      ? { fast: { id: fast.id, current: fast.currentValue } }
      : {}),
  };
}

/** A context window as Buzz labels it: "1m" is 1M. */
export const contextLabel = (value) => String(value).toUpperCase();

/** Thinking ids as Buzz labels them. */
export const effortLabel = (id) =>
  id === "xhigh" ? "Extra high" : `${String(id).charAt(0).toUpperCase()}${String(id).slice(1)}`;

/** A turn's model request, as a Buzz usage observation. Cursor's ACP server
 * reports no token counts, so they are left unknown (absent, not zero), as
 * Buzz's usage views read them. */
export function observationsOf(answer, model, at = Date.now(), requestId) {
  if (!answer || typeof answer.stopReason !== "string") return [];
  return [{ at, model: model || "cursor", tokens: {}, ...(requestId ? { requestId } : {}) }];
}

/** A JSON-RPC error, a thrown error or anything else, as one line of text. */
export function errorText(error) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const data = typeof error.data === "string" ? error.data : error.data?.message;
    return data ? `${error.message}: ${data}` : String(error.message);
  }
  return String(error);
}

/** Whether an error says Cursor has no usable sign-in. */
export const needsSignIn = (error) =>
  error?.code === -32000 || /authentication required|not (signed|logged) in|agent login/i.test(errorText(error));

export const lastLines = (text, count = 6) => text.trim().split("\n").slice(-count).join("\n");

/** `cursor-agent status` output: the account and team it is signed in as. */
export function accountOf(output) {
  // eslint-disable-next-line no-control-regex
  const text = String(output ?? "").replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
  if (/not logged in/i.test(text)) return { signedIn: false };
  const email = /logged in as\s+(\S+)/i.exec(text)?.[1];
  const team = /team:\s*(.+?)(?:\s*\(id [^)]*\))?\s*$/im.exec(text)?.[1]?.trim();
  return email ? { signedIn: true, email, ...(team ? { team } : {}) } : undefined;
}

/** Top-level `<tag>` … `</tag>` framing in a prompt, as Buzz's transcript
 * shows it; text outside any is its `text` section. */
export function promptSections(text) {
  const sections = [];
  const loose = [];
  let open;
  for (const line of String(text).split("\n")) {
    if (open) {
      if (line === `</${open.tag}>`) {
        sections.push({ tag: open.tag, body: open.lines.join("\n") });
        open = undefined;
      } else open.lines.push(line);
      continue;
    }
    const start = /^<([a-z][a-z0-9-]*)(?:\s[^<>]*)?>$/.exec(line);
    if (start && start[1] !== "owner-section" && start[1] !== "plugin-section") open = { tag: start[1], lines: [] };
    else loose.push(line);
  }
  if (open) loose.push(`<${open.tag}>`, ...open.lines);
  const rest = loose.join("\n").trim();
  if (rest) sections.push({ tag: "text", body: rest });
  return sections;
}
