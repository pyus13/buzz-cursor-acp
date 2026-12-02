// A scripted stand-in for Cursor's ACP server (`cursor-agent acp`), speaking
// the protocol as cursor-agent 2026.11 does with the parameterized model
// picker: a model option and each model's own thinking options, Agent, Plan
// and Ask modes, `session/load` in any process (sessions are on disk), a
// prompt sent mid-turn cancelling the earlier one, and a model change that
// starts the model on its default thinking. Hooks make turns hang, fail or
// crash.

const level = (values, current, id = "effort") => ({
  id,
  name: id === "thinking" ? "Thinking" : "Effort",
  category: "thought_level",
  type: "select",
  currentValue: current,
  options: values.map((value) => ({ value, name: value })),
});
/** Each model's options, at their defaults. */
const MODELS = {
  "auto-smart": { name: "Auto", params: () => [] },
  "claude-opus-5-5": {
    name: "Claude Opus 5.5",
    params: () => [
      { id: "context", name: "Context", category: "model_config", type: "select", currentValue: "300k", options: [{ value: "300k", name: "300K" }, { value: "1m", name: "1M" }] },
      level(["low", "medium", "high", "xhigh", "max"], "medium"),
      { id: "fast", name: "Fast", category: "model_config", type: "select", currentValue: "false", options: [{ value: "false", name: "Off" }, { value: "true", name: "Fast" }] },
    ],
  },
  "gpt-5.5": { name: "GPT-5.5", params: () => [level(["none", "low", "medium", "high", "extra-high"], "medium", "reasoning")] },
  "claude-opus-4-8": {
    name: "Claude Opus 4.8",
    params: () => [level(["false", "true"], "true", "thinking"), level(["low", "medium", "high", "xhigh", "max"], "high")],
  },
};
const modelOption = (current) => ({
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: current,
  options: Object.entries(MODELS).map(([value, model]) => ({ value, name: model.name })),
});
const modeOption = (current) => ({
  id: "mode",
  name: "Mode",
  category: "mode",
  type: "select",
  currentValue: current,
  options: ["agent", "plan", "ask"].map((value) => ({ value, name: value })),
});
const optionsOf = (session) => [modeOption(session.mode), modelOption(session.model), ...session.params];

export const STATUS = "\u001b[32m✓\u001b[0m Logged in as dev@example.com\nTeam: Example (id 1)\n";

export function fakeCursor(script = {}) {
  /** What Cursor keeps on disk, shared by its processes: the sessions, the
   * sign-in, and the model the last process chose. */
  const state = { sessions: new Map(), next: 0, processes: [], calls: [], signedIn: true, model: "claude-opus-5-5", commands: [] };
  const spawn = async (id, spawnOptions) => {
    let exit;
    const exited = new Promise((resolve) => {
      exit = resolve;
    });
    const process = {
      id,
      exited,
      killed: false,
      options: spawnOptions,
      /** The sessions this process has open. */
      open: new Set(),
      kill: async () => {
        process.killed = true;
        exit(null);
      },
      crash: (code = 1) => exit(code),
      write: async (line) => {
        const message = JSON.parse(line);
        state.calls.push({ ...message, process });
        if (message.method === "session/cancel") {
          state.sessions.get(message.params.sessionId)?.cancel?.();
          return;
        }
        if (!message.method) return;
        try {
          const result = await handle(message.method, message.params ?? {}, { emit, process });
          if (result !== undefined) emit({ jsonrpc: "2.0", id: message.id, result });
        } catch (error) {
          emit({ jsonrpc: "2.0", id: message.id, error: { code: error.code ?? -32000, message: error.message, ...(error.data ? { data: error.data } : {}) } });
        }
      },
    };
    const emit = (message) =>
      setTimeout(() => {
        if (!process.killed) spawnOptions.onStdout?.(`${JSON.stringify(message)}\n`);
      }, 0);
    state.processes.push(process);
    return process;
  };

  const update = (emit, sessionId, update) => emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
  const authRequired = () =>
    Object.assign(new Error("Authentication required"), { code: -32000, data: { message: "Please run 'agent login' first" } });

  async function handle(method, params, { emit, process }) {
    if (script[method]) {
      const result = await script[method](params, { emit, state, process });
      if (result !== undefined) return result;
    }
    switch (method) {
      case "initialize":
        return {
          protocolVersion: 1,
          authMethods: [{ id: "cursor_login", name: "Cursor Login" }],
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { list: {} },
            mcpCapabilities: { http: true, sse: true },
            promptCapabilities: { image: true },
          },
        };
      case "authenticate":
        state.signedIn = true;
        return {};
      case "cursor/list_available_models":
        if (!state.signedIn) throw authRequired();
        return { models: Object.entries(MODELS).map(([value, model]) => ({ value, name: model.name, configOptions: model.params() })) };
      case "session/new": {
        if (!state.signedIn) throw authRequired();
        const sessionId = `s${++state.next}`;
        const session = { id: sessionId, mode: "agent", model: state.model, params: MODELS[state.model].params(), mcp: params.mcpServers?.[0]?.url, prompts: [] };
        state.sessions.set(sessionId, session);
        process.open.add(sessionId);
        return { sessionId, configOptions: optionsOf(session) };
      }
      case "session/load": {
        const session = state.sessions.get(params.sessionId);
        if (!session)
          throw Object.assign(new Error("Invalid params"), { code: -32602, data: { message: `Session "${params.sessionId}" not found` } });
        session.mcp = params.mcpServers?.[0]?.url;
        session.loads = (session.loads ?? 0) + 1;
        session.mode = "agent";
        process.open.add(params.sessionId);
        // History replays before the answer.
        for (const text of session.prompts) update(emit, params.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text } });
        await new Promise((resolve) => setTimeout(resolve, 1));
        return { configOptions: optionsOf(session) };
      }
      case "session/set_config_option": {
        const session = state.sessions.get(params.sessionId);
        if (params.configId === "mode") session.mode = params.value;
        else if (params.configId === "model") {
          // Every session of the process moves to the model, on its defaults.
          for (const id of process.open) {
            const other = state.sessions.get(id);
            other.model = params.value;
            other.params = MODELS[params.value].params();
          }
          state.model = params.value;
        } else
          session.params = session.params.map((option) => (option.id === params.configId ? { ...option, currentValue: params.value } : option));
        return { configOptions: optionsOf(session) };
      }
      case "session/prompt": {
        const session = state.sessions.get(params.sessionId);
        const text = params.prompt[0].text;
        session.prompts.push(text);
        // A prompt sent while a turn runs takes it over: the earlier prompt
        // is answered `cancelled` at once.
        if (session.running) {
          session.steered = [...(session.steered ?? []), text];
          const earlier = session.answer;
          session.answer = undefined;
          earlier?.({ stopReason: "cancelled" });
          return new Promise((resolve) => (session.answer = resolve));
        }
        if (script.prompt) return script.prompt(params, { session, emit, update: (u) => update(emit, params.sessionId, u), state });
        const call = "call_1";
        update(emit, params.sessionId, { sessionUpdate: "tool_call", toolCallId: call, title: "MCP: tool", kind: "other", status: "pending", rawInput: {} });
        update(emit, params.sessionId, {
          sessionUpdate: "tool_call_update",
          toolCallId: call,
          title: "buzz: send",
          rawInput: { providerIdentifier: "buzz", toolName: "send", args: { text: "hi" } },
        });
        await new Promise((resolve) => setTimeout(resolve, 2));
        return { stopReason: "end_turn" };
      }
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
    }
  }

  /** A turn that runs until cancelled or `finish()`ed. */
  const hanging = () => {
    const turns = [];
    const prompt = (params, { session, update }) =>
      new Promise((resolve) => {
        session.running = true;
        session.answer = resolve;
        update({ sessionUpdate: "tool_call", toolCallId: "call_2", title: "Terminal", kind: "execute", status: "pending", rawInput: {} });
        update({ sessionUpdate: "tool_call_update", toolCallId: "call_2", title: "`sleep 60`", rawInput: { command: "sleep 60" } });
        const end = (stopReason) => {
          session.running = false;
          const answer = session.answer;
          session.answer = undefined;
          answer?.({ stopReason });
        };
        session.cancel = () => end("cancelled");
        turns.push({ session, finish: () => end("end_turn") });
      });
    return { prompt, turns };
  };

  /** `host.runCommand`, for the manifest's `status` and `logout`. */
  const runCommand = async (id) => {
    state.commands.push(id);
    if (id === "status") return state.signedIn ? STATUS : "Not logged in\n";
    if (id === "logout") {
      state.signedIn = false;
      return "Logged out\n";
    }
    return null;
  };

  return { spawn, state, hanging, runCommand };
}

export function fakeHostFor(cursor, { files = {} } = {}) {
  const servers = [];
  /** What the `save-mcp-disabled` process saved, by workspace key. */
  const saved = [];
  return {
    servers,
    saved,
    files,
    spawn: async (id, options) => {
      if (id !== "save-mcp-disabled") return cursor.spawn(id, options);
      let exit;
      const exited = new Promise((resolve) => (exit = resolve));
      return {
        exited,
        write: async () => {},
        end: async (data) => {
          saved.push({ key: options.args[0], names: JSON.parse(data) });
          exit(0);
        },
        kill: async () => exit(null),
      };
    },
    runCommand: cursor.runCommand,
    resolveDirectory: async (path) => path.replace(/^~/, "/home/test"),
    readFile: async (path) => {
      const full = path.replace(/^~/, "/home/test");
      if (full in files) return new TextEncoder().encode(files[full]);
      throw new Error("No such file");
    },
    serveMcp: async (handler) => {
      let close;
      const server = {
        url: `http://127.0.0.1/mcp/${servers.length + 1}`,
        headers: [{ name: "Authorization", value: "Bearer t" }],
        open: true,
        handler,
        closed: new Promise((resolve) => {
          close = resolve;
        }),
        close: async () => {
          server.open = false;
          close();
        },
        /** As Buzz does when another program used the token. */
        stopByHost: () => {
          server.open = false;
          close();
        },
      };
      servers.push(server);
      return server;
    },
  };
}

export const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
