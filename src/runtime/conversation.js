// One Buzz conversation (a thread, or a whole channel) and the Cursor session
// that continues it, in a Cursor process of its own: its turns run one at a
// time, a message that arrives mid-turn is steered into it, and an idle
// session's process stops until it is needed.
import {
  choicesOf,
  contextLabel,
  effortLabel,
  extrasOf,
  errorText,
  nearestLevel,
  observationsOf,
  optionOf,
  steerPrompt,
  stepOf,
  streamFailureOf,
  thinkingOf,
  withKind,
  fingerprint,
  withSystemPrompt,
  withSystemUpdate,
} from "../acp/protocol.js";
import { agentMode, IDLE_MS, MODES, START_TIMEOUT_MS, TITLE } from "../constants.js";
import { sameSession, sessionShape } from "../config.js";

export const STOPPED = Object.freeze({ ok: true, stopped: true });
/** How long a reset waits for a cancelled turn to end before closing. */
const SETTLE_MS = 5_000;
/** How long a turn may go on after Cursor said its connection failed, before
 * it is cancelled; and how long a cancel may take before the process stops. */
const FAILURE_GRACE_MS = 60_000;
const CANCEL_GRACE_MS = 15_000;
/** How long a turn may go without a word from Cursor before it is ended:
 * Cursor's CLI can stop mid-turn without an error. A tool still running,
 * such as a long build, may take longer. */
export const SILENCE_MS = 10 * 60_000;
export const TOOL_SILENCE_MS = 60 * 60_000;
const SILENCE_CHECK_MS = 30_000;
const minutes = (ms) => Math.round(ms / 60_000);
const EVENT_ID = /\b[0-9a-f]{64}\b/;
const MESSAGE_TOOLS = new Set(["send", "reply_in_subthread"]);
/** Told with each turn in Plan, where Buzz declines anything that would
 * change something: Cursor's own plan mode doesn't post its plan. */
export const PLAN_NOTE = `<plan-mode>
You are in plan mode. Research and plan only: read files and search, but don't create, edit, move or delete files or run commands that change anything; Buzz declines them. When your plan is ready, post it with Buzz's send tool.
</plan-mode>`;
/** Sent when a turn in Plan ended on a declined tool with no plan posted. */
export const PLAN_NUDGE = `<plan-mode>
That was declined: you are in plan mode, and nothing may change. Don't try it again. Post your plan now with Buzz's send tool.
</plan-mode>`;
/** Asked of a session to compact it: its summary starts the next session. */
export const COMPACT_PROMPT = `<compact-request>
This session is being compacted to free context. Write a summary of the conversation so far that a fresh session can continue from: who asked for what, what was decided and done, files and commands that matter, open questions and next steps. Reply with the summary only, in plain text. Don't use any tools and don't post anything to Buzz.
</compact-request>`;
/** A turn's prompt text, with the plan note in Plan. */
export const turnText = (text, mode) => (mode === "plan" ? `${text}\n\n${PLAN_NOTE}` : text);
/** A compacted session's summary, before the next session's first prompt. */
const withSummary = (text, summary) =>
  summary ? `<previous-session-summary>\n${summary.trim()}\n</previous-session-summary>\n\n${text}` : text;
/** Updates that come with a session, not from a turn Cursor began. */
const AMBIENT = new Set(["available_commands_update", "current_mode_update", "config_option_update", "usage_update"]);

/** The `session/new` and `session/load` parameters for a session in `cwd`
 * whose Buzz tools `mcp` serves. */
export function sessionParams(cwd, mcp) {
  return {
    cwd,
    mcpServers: [{ type: "http", name: "buzz", url: mcp.url, headers: mcp.headers.map((header) => ({ ...header })) }],
  };
}

async function setOption(connection, sessionId, options, id, value) {
  const changed = await connection.request("session/set_config_option", { sessionId, configId: id, value }, START_TIMEOUT_MS);
  return Array.isArray(changed?.configOptions)
    ? changed.configOptions
    : options.map((item) => (item.id === id ? { ...item, currentValue: value } : item));
}

/** Sets a session's mode, model, thinking, context and Fast where they
 * differ from `wanted`. A model the session does not offer is left alone,
 * except a synced one, which stops the turn (NIP-AP: never replace a synced
 * setting with a default). A thinking level moves to the model's nearest, so
 * a model change keeps how much it thinks. What isn't chosen goes back to
 * the model's own default (`defaults(model)`), so a session reverts when a
 * choice is cleared. Returns the session's options after. */
export async function applyOptions(connection, sessionId, configOptions, wanted, defaults = () => ({})) {
  let options = configOptions;
  for (const category of ["mode", "model"]) {
    const [value, synced] = wanted[category] ?? [];
    const option = optionOf(options, category);
    if (!option || !value || option.currentValue === value) continue;
    if (!choicesOf(option.options).some((choice) => choice.value === value)) {
      if (synced) throw new Error(`This agent's synced ${category} "${value}" isn't offered by ${TITLE}. Change it in Settings.`);
      continue;
    }
    options = await setOption(connection, sessionId, options, option.id, value);
  }
  const model = optionOf(options, "model")?.currentValue;
  const own = defaults(model) ?? {};
  const level = nearestLevel(thinkingOf(options).levels, wanted.thinking?.[0] || own.effort);
  const extras = extrasOf(options);
  const context = wanted.context?.[0] === "max" ? extras.context?.max : own.context;
  const fast = wanted.fast?.[0] === "on" ? "true" : wanted.fast?.[0] === "off" ? "false" : own.fast;
  const set = {
    ...(level?.set ?? {}),
    ...(extras.context && context && extras.context.values.includes(context) ? { [extras.context.id]: context } : {}),
    ...(extras.fast && fast ? { [extras.fast.id]: fast } : {}),
  };
  for (const [id, value] of Object.entries(set))
    if (options.find((option) => option.id === id)?.currentValue !== value)
      options = await setOption(connection, sessionId, options, id, value);
  return options;
}

/** The options a turn runs with: a per-message pick, else the agent's own
 * setting, else this device's default, else Cursor's (`fallback.model`).
 * Only a value the agent's synced settings chose counts as synced. */
export function wantedOptions(delivery, settings, defaults, fallback = {}) {
  const synced = delivery.synced ?? {};
  const effective = defaults.effective(settings);
  const model = delivery.model || (effective.model === "default" ? fallback.model : effective.model);
  const effort = delivery.effort || (delivery.model ? "" : effective.effort === "default" ? "" : effective.effort);
  return {
    mode: [agentMode(settings.mode), "mode" in synced],
    model: [model, !delivery.model && Boolean(settings.model) && "model" in synced],
    // A model takes the thinking level asked for, moved to its nearest.
    thinking: [effort],
    context: [settings.context],
    fast: [settings.fast],
  };
}

/** What a turn's `stopReason` means for Buzz. */
export function outcomeOf(stopReason) {
  if (stopReason === "cancelled") return STOPPED;
  if (stopReason === "refusal") return { ok: false, error: "Cursor declined to continue this turn." };
  if (stopReason === "max_tokens")
    return { ok: false, error: "Cursor's context window is full. Compact the session or start a new one." };
  if (stopReason === "max_turn_requests") return { ok: false, error: "Cursor stopped this turn: it reached its turn limit." };
  return { ok: true };
}

const transcriptOutcome = (result) => (result.stopped ? "stopped" : result.ok ? "ended" : "error");

/** Whether a failed prompt left the session unusable, so the next turn should
 * open it again (Cursor reloads it from its own history). */
const sessionLost = (error, connection) =>
  Boolean(connection?.closed) || /session has ended|exited unexpectedly|not found|unknown session|no such session/i.test(errorText(error));

/** Whether `session/load` failed because Cursor no longer has the session. */
const sessionGone = (error) =>
  error?.code === -32002 || /not found|unknown session|no such session|does not exist/i.test(errorText(error));

class Turn {
  constructor(delivery, { compacting = false } = {}) {
    this.receipts = delivery ? [delivery] : [];
    this.compacting = compacting;
    /** Whether the session reported anything, so the turn began. */
    this.updated = false;
    this.named = false;
    this.step = "";
    /** Whether a message was posted, and whether Buzz declined a tool. */
    this.posted = false;
    this.declined = false;
    /** Cursor's reply text, for a compaction's summary. */
    this.said = "";
    /** Cursor's own error, when its connection failed mid-turn. */
    this.failure = undefined;
    /** Whether Cursor went silent, so the turn is reported even if it posted. */
    this.stalled = false;
    this.watchdog = undefined;
    /** When Cursor last said anything about the turn, and its tools running. */
    this.heard = Date.now();
    this.running = new Set();
    this.silence = undefined;
    /** The prompt request the turn ends with: a steered message's, once one
     * joins it, as Cursor then answers the earlier one at once. */
    this.request = undefined;
    this.record = undefined;
    this.done = new Promise((resolve) => {
      this.finish = (result) => {
        clearTimeout(this.watchdog);
        clearInterval(this.silence);
        resolve(result);
      };
    });
  }

  get latest() {
    return this.receipts.at(-1);
  }
}

export class Conversation {
  constructor(agent, key, record) {
    this.agent = agent;
    this.key = key;
    /** `{ sessionId?, cursor?, shape?, whole?, where?, summary?, at }`, or
     * undefined. A compacted conversation keeps its summary, and no session,
     * until its next session starts from it. */
    this.record = record;
    /** The conversation's own Cursor process, while its session is open. */
    this.connection = undefined;
    this.live = false;
    this.options = undefined;
    /** The model and thinking level the session started on: its defaults. */
    this.started = {};
    this.mcp = undefined;
    this.handler = undefined;
    this.unsubscribe = undefined;
    /** Each tool call's kind, which only Cursor's first update of it says. */
    this.kinds = new Map();
    /** The turn Cursor is running, or a compaction. */
    this.turn = undefined;
    /** The queued item being prepared to run, until its turn starts. */
    this.starting = undefined;
    this.queue = [];
    this.pumping = false;
    this.steering = Promise.resolve();
    this.idleTimer = undefined;
    /** The permission mode the session runs in, for its permission prompts. */
    this.mode = undefined;
    this.used = record?.at ?? 0;
  }

  get busy() {
    return Boolean(this.turn || this.starting || this.queue.length);
  }

  /** As Buzz's session controls show it. */
  get controlState() {
    if (this.turn?.compacting) return "compacting";
    return this.busy ? "active" : "idle";
  }

  /** A DM, Solo chat or channel-scoped conversation: one per channel. */
  get whole() {
    return Boolean(this.record?.whole ?? this.wholeNow);
  }

  // --- deliveries

  /** Runs a mention or wake in this conversation: steered into the running
   * turn when it can be, else queued as the next turn. */
  async deliver(delivery, conversation, settings) {
    this.used = Date.now();
    this.wholeNow = conversation.key === conversation.channel;
    if (typeof conversation.where === "string") this.where = conversation.where;
    if (await this.trySteer(delivery, conversation, settings)) return;
    const item = { delivery, conversation, settings, stopped: false };
    item.done = new Promise((resolve) => {
      item.resolve = resolve;
    });
    this.queue.push(item);
    delivery.workingUntil(item.done);
    delivery.interruptible?.(async () => this.stop(item));
    this.agent.changed();
    void this.pump();
  }

  /** Steers one message at a time, so each sees the last one's cursor. */
  trySteer(delivery, conversation, settings) {
    const attempt = this.steering.then(() => this.steer(delivery, conversation, settings));
    this.steering = attempt.catch(() => false);
    return attempt;
  }

  /** Cursor takes a prompt sent while a turn runs into that turn, and
   * answers the turn's earlier prompt at once: the turn then ends with this
   * one's answer. */
  async steer(delivery, conversation, settings) {
    const turn = this.turn;
    // A message that picks another model or level, or another permission
    // mode (another process), runs as its own turn.
    if (
      !turn?.request ||
      turn.compacting ||
      !this.live ||
      !this.connection?.canSteer ||
      delivery.model ||
      delivery.effort ||
      settings.mode !== this.mode
    )
      return false;
    let prompt;
    try {
      prompt = await this.agent.kit.turnPrompt(delivery, conversation, this.cursorOption());
    } catch (error) {
      console.warn("cursor-acp: could not build a steered prompt", error);
      return false;
    }
    if (this.turn !== turn || !this.live) {
      prompt.restore();
      return false;
    }
    const text = turnText(steerPrompt(prompt.text), this.mode);
    turn.request = this.connection.request("session/prompt", {
      sessionId: this.record.sessionId,
      prompt: [{ type: "text", text }],
    });
    turn.heard = Date.now();
    this.record.cursor = prompt.cursor;
    this.save();
    turn.record?.prompt(delivery, text, true);
    turn.latest?.superseded?.();
    turn.receipts.push(delivery);
    turn.step = "";
    delivery.acknowledged?.();
    delivery.workingUntil(turn.done);
    delivery.interruptible?.(async () => this.stop());
    return true;
  }

  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.turn && this.queue.length && !this.agent.disposed) {
        const item = this.queue.shift();
        if (item.stopped) {
          item.resolve(STOPPED);
          continue;
        }
        if (item.delivery.current && !item.delivery.current()) {
          item.delivery.ignored?.();
          item.resolve({ ok: true });
          continue;
        }
        this.starting = item;
        this.agent.changed();
        const result = await this.runTurn(item).catch((error) =>
          this.agent.disposed ? STOPPED : { ok: false, error: errorText(error) },
        );
        this.starting = undefined;
        item.resolve(result);
        if (!result.ok && result.error) await this.agent.report(item, result.error);
      }
    } finally {
      this.pumping = false;
      this.starting = undefined;
      this.scheduleIdle();
      this.agent.changed();
    }
  }

  /** Waits for the turn's last prompt, and records each model request. */
  async settle(turn, conversation) {
    for (;;) {
      const request = turn.request;
      const answer = await request;
      void this.agent.recordUsage({
        sessionId: this.record?.sessionId,
        channelId: conversation?.channel,
        root: conversation?.root,
        observations: observationsOf(answer, optionOf(this.options, "model")?.currentValue),
      });
      if (turn.request === request) return answer;
    }
  }

  async runTurn(item, retried = false) {
    const { delivery, conversation, settings } = item;
    await this.open(delivery, conversation, settings);
    if (item.stopped) return STOPPED;
    const { catalog } = this.agent.runtime;
    const fallback = { model: (await catalog.defaultModel()) ?? this.started.model };
    this.options = await applyOptions(
      this.connection,
      this.record.sessionId,
      this.options,
      wantedOptions(delivery, settings, this.agent.defaults, fallback),
      (model) => catalog.modelDefaults(model),
    );
    this.mode = settings.mode;
    if (item.stopped) return STOPPED;
    // Read as each turn starts, as Buzz's Claude does, so a change to the
    // instructions, memory or team reaches the session.
    this.system = await this.agent.kit.systemPrompt(delivery, {
      scope: settings.scope,
      cwd: await this.agent.workspace(settings),
      instructions: settings.instructions,
    });
    const before = this.record.cursor;
    const prompt = await this.agent.kit.turnPrompt(delivery, conversation, this.cursorOption());
    if (item.stopped) {
      prompt.restore();
      return STOPPED;
    }
    const turn = new Turn(delivery);
    const { connection } = this;
    const fresh = Boolean(this.fresh);
    const summary = fresh ? this.record.summary : undefined;
    const seen = this.record.system;
    const system = this.system ? fingerprint(this.system) : undefined;
    const changed = !fresh && Boolean(system) && seen !== system;
    turn.record = await this.agent.transcripts.begin(this.agent.key, this.key, {
      sessionId: this.record.sessionId,
      newSession: fresh,
      channelId: conversation.channel,
      root: conversation.root,
      delivery,
      system: fresh || changed ? this.system : undefined,
      prompt: withSummary(prompt.text, summary),
      config: this.configLabels(),
    });
    this.fresh = false;
    this.turn = turn;
    this.listen(turn);
    this.starting = undefined;
    this.agent.changed();
    let result;
    try {
      // A new session's first prompt carries Buzz's system prompt, and a
      // compacted conversation's summary.
      const text = turnText(withSummary(prompt.text, summary), settings.mode);
      turn.request = connection.request("session/prompt", {
        sessionId: this.record.sessionId,
        prompt: [
          { type: "text", text: fresh ? withSystemPrompt(text, this.system) : changed ? withSystemUpdate(text, this.system) : text },
        ],
      });
      // Saved once sent: the session has been shown it.
      this.record.cursor = prompt.cursor;
      if (summary) delete this.record.summary;
      if (system) this.record.system = system;
      this.save();
      delivery.acknowledged?.();
      let answer = await this.settle(turn, conversation);
      // A plan that ended on a declined tool is asked for, once.
      if (settings.mode === "plan" && answer?.stopReason === "end_turn" && turn.declined && !turn.posted && this.live) {
        turn.declined = false;
        turn.record.prompt(delivery, PLAN_NUDGE, true);
        turn.request = connection.request("session/prompt", {
          sessionId: this.record.sessionId,
          prompt: [{ type: "text", text: PLAN_NUDGE }],
        });
        answer = await this.settle(turn, conversation);
      }
      result = outcomeOf(answer?.stopReason);
      if (turn.failure && (turn.stalled || !turn.posted) && result.stopped) result = { ok: false, error: turn.failure };
    } catch (error) {
      if (!turn.updated) {
        // Cursor never began: the next prompt shows the same messages.
        prompt.restore();
        if (this.record) {
          this.record.cursor = before;
          if (summary) this.record.summary = summary;
          this.record.system = seen;
        }
        // A new session that never saw its first prompt shows it the system
        // prompt next time.
        if (fresh) this.fresh = true;
      }
      if (sessionLost(error, connection)) this.lose();
      if (turn.failure) result = { ok: false, error: turn.failure };
      else if (this.agent.disposed || connection.stopped) result = STOPPED;
      // Once, and only for its own message: one steered into it would be lost.
      else if (!turn.updated && !retried && turn.receipts.length === 1 && sessionLost(error, connection)) {
        this.turn = undefined;
        this.starting = item;
        turn.record.end({ outcome: "error", error: `${errorText(error)} (retrying)` });
        turn.finish({ ok: true });
        return this.runTurn(item, true);
      } else result = { ok: false, error: errorText(error) };
    } finally {
      if (this.turn === turn) this.turn = undefined;
      if (this.record) this.record.at = Date.now();
      this.save();
      this.agent.changed();
    }
    turn.record.end({ outcome: transcriptOutcome(result), error: result.error });
    turn.finish(result);
    return result;
  }

  cursorOption() {
    return this.record?.cursor ? { cursor: this.record.cursor } : undefined;
  }

  /** The model, thinking and permissions a turn runs with, as its
   * transcript shows them. */
  configLabels() {
    const model = optionOf(this.options, "model");
    const modelName = choicesOf(model?.options).find((choice) => choice.value === model?.currentValue)?.name;
    const thinking = thinkingOf(this.options).current;
    const { context, fast } = extrasOf(this.options);
    const mode = MODES.find(([id]) => id === this.mode)?.[1];
    return [
      modelName,
      thinking && `${effortLabel(thinking)} thinking`,
      context?.current && `${contextLabel(context.current)} context`,
      fast?.current === "true" && "Fast",
      mode,
    ].filter(Boolean);
  }

  // --- the Cursor session

  /** Makes the session live for this turn: reuses it, or starts the
   * conversation's Cursor process and reloads the session in it or starts a
   * new one, each with a fresh MCP server (a server takes one MCP session).
   * Another permission mode is another process: Cursor takes it at start. */
  async open(delivery, conversation, settings) {
    const agentHandle = delivery.agent;
    const cwd = await this.agent.workspace(settings);
    this.mode = settings.mode;
    this.handler = this.agent.tools(agentHandle, conversation, cwd);
    const shape = sessionShape(settings);
    const same = this.record?.shape === undefined || sameSession(this.record.shape, shape);
    if (this.live && this.connection && !this.connection.closed && same && this.connection.mode === settings.mode) {
      this.record.shape = shape;
      this.agent.opened(this); // Most recently used.
      return;
    }
    await this.close();
    // Another workspace or scope is another session.
    if (!same) this.forget();
    await this.agent.makeRoom(this);
    // Counted from now, so opens running at once share the budget.
    this.agent.opened(this);
    try {
      await this.start(delivery, settings, cwd, shape);
    } catch (error) {
      this.lose();
      throw error;
    }
  }

  async start(delivery, settings, cwd, shape) {
    const connection = await this.agent.start(delivery.agent, settings, {
      permissionMode: () => this.mode,
      onDeclined: () => {
        if (this.turn) this.turn.declined = true;
      },
    });
    this.connection = connection;
    connection.onClose((reason, stopped) => {
      if (this.connection !== connection) return;
      if (!stopped) console.warn(`cursor-acp: ${reason}`);
      this.lose();
      this.agent.changed();
    });
    const mcp = await this.agent.host.serveMcp((message) => this.answerMcp(message));
    this.mcp = mcp;
    // Buzz stops a server whose token another program used: reopen next turn.
    void mcp.closed?.then(() => {
      if (this.mcp === mcp) this.lose();
    });
    const params = sessionParams(cwd, mcp);
    let opened;
    if (this.record?.sessionId && connection.canLoad)
      opened = await connection
        .request("session/load", { sessionId: this.record.sessionId, ...params }, START_TIMEOUT_MS)
        .catch((error) => {
          // Only a session Cursor no longer has is given up; anything else
          // (a crash, a timeout) fails this turn and keeps it for the next.
          if (connection.closed || !sessionGone(error)) throw error;
          console.warn("cursor-acp: the saved session is gone; starting a new one", error);
          return undefined;
        });
    this.fresh = !opened;
    if (!opened) {
      // A compacted conversation carries its summary and what it has seen.
      const carried = this.record?.summary ? { cursor: this.record.cursor, summary: this.record.summary } : {};
      if (this.record) this.forget();
      opened = await connection.request("session/new", params, START_TIMEOUT_MS);
      // A new session has been shown nothing yet, but a summary.
      this.record = { sessionId: opened.sessionId, at: Date.now(), ...carried };
    }
    this.record.shape = shape;
    this.record.whole = this.whole;
    if (this.where) this.record.where = this.where;
    this.options = opened.configOptions;
    this.started = {
      model: optionOf(this.options, "model")?.currentValue,
      effort: thinkingOf(this.options).current,
    };
    this.kinds.clear();
    this.unsubscribe = connection.onSession(this.record.sessionId, (update) => this.update(update));
    this.live = true;
    this.save();
  }

  /** Answers the session's Buzz tools with this turn's handler, recording
   * the messages its message tools post. */
  answerMcp(message) {
    if (!this.handler)
      return Promise.resolve(
        message?.id === undefined
          ? undefined
          : { jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "No Buzz turn is running" } },
      );
    const answer = Promise.resolve(this.handler(message));
    const call = message?.method === "tools/call" ? message.params : undefined;
    const record = this.turn?.record;
    if (!record || !MESSAGE_TOOLS.has(call?.name)) return answer;
    return answer.then((reply) => {
      const result = reply?.result;
      if (!reply?.error && !result?.isError) {
        if (this.turn) this.turn.posted = true;
        const said = (Array.isArray(result?.content) ? result.content : []).map((part) => part?.text ?? "").join("\n");
        record.posted(call.arguments?.text, EVENT_ID.exec(said)?.[0]);
      }
      return reply;
    });
  }

  update(raw) {
    if (raw.sessionUpdate === "config_option_update" && Array.isArray(raw.configOptions)) {
      this.options = raw.configOptions;
      return;
    }
    const update = withKind(raw, this.kinds);
    const turn = this.turn;
    if (!turn) return;
    turn.heard = Date.now();
    turn.record?.update(update);
    if (AMBIENT.has(update.sessionUpdate)) return;
    turn.updated = true;
    if (typeof update.toolCallId === "string") {
      if (update.status === "completed" || update.status === "failed") turn.running.delete(update.toolCallId);
      else if (update.sessionUpdate === "tool_call" || update.status === "in_progress") turn.running.add(update.toolCallId);
    }
    if (update.sessionUpdate === "session_info_update") {
      if (typeof update.title === "string" && update.title && !turn.named) {
        turn.named = true;
        for (const receipt of turn.receipts) receipt.named?.(update.title);
      }
      return;
    }
    const failure = streamFailureOf(update);
    if (failure && !turn.failure) this.watch(turn, `Cursor lost its connection mid-turn (${failure}).`);
    if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text" && !failure)
      turn.said += update.content.text ?? "";
    if (turn.compacting) return;
    const step = stepOf(update);
    if (!step) return;
    const label = `${step.tool}\u0000${step.target ?? ""}`;
    if (label === turn.step) return;
    turn.step = label;
    turn.latest?.step?.(step.tool, step.target);
  }

  /** Cursor said its connection failed, and such a turn may never end: if it
   * hasn't soon, it is ended. */
  watch(turn, failure) {
    turn.failure = failure;
    turn.watchdog = setTimeout(() => this.abandon(turn), FAILURE_GRACE_MS);
  }

  /** Ends a turn Cursor went silent in: Cursor's CLI can stop mid-turn
   * without an error, and the conversation would stay busy for good. */
  listen(turn) {
    turn.heard = Date.now();
    turn.silence = setInterval(() => {
      if (this.turn !== turn) return clearInterval(turn.silence);
      const limit = turn.running.size ? TOOL_SILENCE_MS : SILENCE_MS;
      if (turn.stalled || Date.now() - turn.heard < limit) return;
      turn.stalled = true;
      turn.failure = `Cursor stopped responding: nothing for ${minutes(limit)} minutes${turn.running.size ? " while a tool ran" : ""}, so the turn was ended. Mention the agent to carry on in the same session.`;
      clearTimeout(turn.watchdog);
      this.abandon(turn);
    }, SILENCE_CHECK_MS);
  }

  /** Cancels the turn, and stops its process if that doesn't end it. */
  abandon(turn) {
    if (this.turn !== turn || !this.connection) return;
    this.connection.notify("session/cancel", { sessionId: this.record?.sessionId });
    turn.watchdog = setTimeout(() => {
      if (this.turn === turn) this.lose();
    }, CANCEL_GRACE_MS);
  }

  /** The session can't be used as it is: its process stops, and the next
   * turn reloads the session in a new one. */
  lose() {
    this.live = false;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    const mcp = this.mcp;
    this.mcp = undefined;
    void mcp?.close().catch(() => {});
    const connection = this.connection;
    this.connection = undefined;
    // A process that ended by itself is not reported as stopped by Buzz.
    if (connection && !connection.closed) void connection.stop();
    this.agent.closed(this);
  }

  /** Stops the session's process and MCP server, keeping the record so the
   * next turn reloads it. */
  async close() {
    clearTimeout(this.idleTimer);
    this.lose();
  }

  /** Forgets the session: the next turn starts a new one. Its transcript
   * stays. */
  forget() {
    this.record = undefined;
    this.agent.forget(this.key);
  }

  save() {
    this.agent.save(this);
  }

  scheduleIdle() {
    clearTimeout(this.idleTimer);
    if (!this.live || this.busy) return;
    this.idleTimer = setTimeout(() => {
      if (!this.busy) void this.close();
    }, IDLE_MS);
  }

  // --- controls

  /** Stops `item` if it is still queued or starting, else the running turn. */
  stop(item) {
    if (item) {
      const queued = this.queue.indexOf(item);
      if (queued >= 0) {
        this.queue.splice(queued, 1);
        item.resolve(STOPPED);
        this.agent.changed();
        return;
      }
    }
    if (this.starting && (!item || this.starting === item)) this.starting.stopped = true;
    if (item && this.turn && !this.turn.receipts.includes(item.delivery)) return;
    if (this.turn && this.record && this.connection && !this.connection.closed)
      this.connection.notify("session/cancel", { sessionId: this.record.sessionId });
  }

  /** Stops everything: the running turn and every queued message. */
  interrupt() {
    for (const item of this.queue.splice(0)) item.resolve(STOPPED);
    this.stop();
    this.agent.changed();
  }

  /** Ends the session for good; the next message starts a new one. */
  async reset() {
    // A turn running or still opening its session ends first, so the session
    // is not closed and forgotten underneath it.
    const pending = [this.turn?.done, this.starting?.done].filter(Boolean);
    this.interrupt();
    if (pending.length)
      await Promise.race([Promise.all(pending), new Promise((resolve) => setTimeout(resolve, SETTLE_MS))]);
    await this.close();
    this.forget();
    this.agent.changed();
  }

  /** Compacts the conversation to free context. Cursor has no `/compact`
   * over ACP, so the session writes a summary of itself, and the next
   * message starts a new session from that summary. */
  async compact() {
    if (this.busy) throw new Error("Wait for the active turn to finish first.");
    if (!this.record?.sessionId) throw new Error("This conversation has no Cursor session yet.");
    if (!this.live)
      throw new Error("This conversation's Cursor session is closed. It opens again with the next message.");
    const turn = new Turn(undefined, { compacting: true });
    const [channelId, root] = this.key.split("/");
    turn.record = await this.agent.transcripts.begin(this.agent.key, this.key, {
      sessionId: this.record.sessionId,
      newSession: false,
      channelId,
      root,
      config: this.configLabels(),
    });
    turn.record.status("Compacting the session to free context.");
    this.turn = turn;
    this.listen(turn);
    this.agent.changed();
    try {
      turn.request = this.connection.request("session/prompt", {
        sessionId: this.record.sessionId,
        prompt: [{ type: "text", text: COMPACT_PROMPT }],
      });
      let outcome = outcomeOf((await this.settle(turn, { channel: channelId, root }))?.stopReason);
      const summary = turn.said.trim();
      if (outcome.ok && !outcome.stopped && !summary) outcome = { ok: false, error: "Cursor wrote no summary." };
      if (outcome.ok && !outcome.stopped) {
        const { cursor, shape, whole, where } = this.record;
        this.lose();
        this.record = { cursor, shape, whole, where, summary, at: Date.now() };
        this.save();
        turn.record.status("Compacted: the next message starts a new session from this summary.");
      }
      turn.record.end({ outcome: transcriptOutcome(outcome), error: outcome.error });
      turn.finish(outcome);
      if (!outcome.ok) throw new Error(outcome.error);
    } catch (error) {
      turn.record.end({ outcome: "error", error: errorText(error) });
      turn.finish({ ok: false, error: errorText(error) });
      throw error;
    } finally {
      if (this.turn === turn) this.turn = undefined;
      this.agent.changed();
      void this.pump();
    }
  }

  /** The agent is gone: stop quietly; its process is being stopped too. */
  dispose() {
    clearTimeout(this.idleTimer);
    for (const item of this.queue.splice(0)) item.resolve(STOPPED);
    if (this.starting) this.starting.stopped = true;
    this.lose();
  }
}
