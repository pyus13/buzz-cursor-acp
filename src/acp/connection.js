// One Cursor CLI process (`cursor-agent acp`, the manifest's process) and its
// JSON-RPC connection: newline-delimited messages over stdio, as the Agent
// Client Protocol defines them.
import { ADAPTER_ENV, CURSOR_LOGIN, INSTALL_COMMAND, PROCESS, START_TIMEOUT_MS, STDERR_LIMIT, TITLE } from "../constants.js";
import { declinedBy, errorText, lastLines, permissionAnswer } from "./protocol.js";

/* global __VERSION__ */
const CLIENT_INFO = { name: "buzz-cursor-acp", version: typeof __VERSION__ === "string" ? __VERSION__ : "dev" };
/** Where Cursor keeps this harness's settings and sessions: apart from the
 * person's own (~/.cursor), so an agent's model choice never becomes their
 * terminal's. The sign-in, in the system keychain, is shared. */
export const CONFIG_DIR = "~/.cursor/buzz-acp";

/** Cursor's own permission setting for a Buzz permission mode: Bypass runs
 * every command (`--force`), Auto lets Cursor's reviewer decide
 * (`--auto-review`), and the rest ask Buzz for what Cursor's allowlist does
 * not cover. */
export const modeArgs = (mode) =>
  mode === "bypassPermissions" ? ["--force"] : mode === "auto" ? ["--auto-review"] : [];

export class AcpConnection {
  /** Starts Cursor's CLI in `cwd` and completes the ACP handshake. With an
   * `agent`, the process carries a Buzz credential that acts as that agent,
   * so `buzz` commands Cursor runs reach the community as it. `mode` is the
   * Buzz permission mode it runs in, for its whole life. With `quiet` (a
   * `QuietMcp`), the person's own MCP servers stay out of its sessions. */
  static async start(host, { cwd, agent, mode, permissionMode, onStderr, onDeclined, quiet } = {}) {
    const connection = new AcpConnection(permissionMode, onStderr, onDeclined);
    connection.mode = mode;
    try {
      const configDir = await host.resolveDirectory(CONFIG_DIR);
      await quiet?.apply(host, cwd);
      await connection.spawn(host, cwd, agent, [...modeArgs(mode), "acp"], configDir);
      if (agent && typeof connection.process.actAs === "function")
        await connection.process.actAs({ pubkey: agent.pubkey, relay: agent.relay }).catch((error) => {
          // Only `buzz` commands inside Cursor's tools lose their identity.
          console.warn("cursor-acp: could not bind the agent's credential", error);
        });
      connection.info = await connection.request(
        "initialize",
        {
          protocolVersion: 1,
          // Cursor reads and writes files and runs commands itself. The
          // parameterized picker gives each model's thinking its own option.
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
            _meta: { parameterizedModelPicker: true },
          },
          clientInfo: CLIENT_INFO,
        },
        START_TIMEOUT_MS,
      );
      return connection;
    } catch (error) {
      // A process that never finished starting is not left running.
      void connection.stop();
      throw error;
    }
  }

  /** `permissionMode(sessionId)`: the mode a session runs in, which decides
   * how its permission prompts are answered. */
  constructor(permissionMode = () => undefined, onStderr = undefined, onDeclined = undefined) {
    this.permissionMode = permissionMode;
    this.onStderr = onStderr;
    /** `onDeclined(sessionId)`: Buzz declined one of the session's tools. */
    this.onDeclined = onDeclined;
    this.process = undefined;
    this.info = undefined;
    /** Why the connection ended; undefined while it is open. */
    this.closed = undefined;
    /** Set when this side ended it, so its end is not reported as a failure. */
    this.stopped = false;
    this.stderr = "";
    this.nextId = 0;
    this.pending = new Map();
    this.sessionListeners = new Map();
    this.closeListeners = new Set();
  }

  async spawn(host, cwd, agent, args, configDir) {
    let buffer = "";
    try {
      this.process = await host.spawn(PROCESS, {
        cwd,
        args,
        // Settings and data (per-workspace state) apart from the person's own.
        // BUZZ_CURSOR_AGENT lets the person's own Cursor and Claude Code hooks
        // tell an agent's tool calls from their own sessions' and skip them.
        env: { ...ADAPTER_ENV, CURSOR_CONFIG_DIR: configDir, CURSOR_DATA_DIR: configDir, BUZZ_CURSOR_AGENT: "1" },
        ...(agent ? { agentCredential: true } : {}),
        onStdout: (data) => {
          buffer += data;
          for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            if (line) this.receive(line);
          }
        },
        onStderr: (data) => {
          this.stderr = (this.stderr + data).slice(-STDERR_LIMIT);
          this.onStderr?.();
        },
      });
    } catch (error) {
      const reason = errorText(error);
      // No cursor-agent: Cursor's CLI isn't installed, or not where Buzz looks.
      throw new Error(
        /no such file|not found|os error 2|enoent/i.test(reason)
          ? `${TITLE} needs Cursor's CLI on this computer. Install it in a terminal with ${INSTALL_COMMAND} then press Check again in Settings → Agent setup.`
          : `Could not start Cursor's CLI (${reason}).`,
      );
    }
    void this.process.exited.then(
      (code) => {
        const status = code === null || code === undefined ? "" : ` with exit code ${code}`;
        const said = this.stderr.trim() ? `:\n${lastLines(this.stderr)}` : "";
        this.close(`${TITLE} stopped${status}${said}`);
      },
      (error) => this.close(`${TITLE} stopped: ${errorText(error)}`),
    );
  }

  get capabilities() {
    return this.info?.agentCapabilities ?? {};
  }

  get sessionCapabilities() {
    return this.capabilities.sessionCapabilities ?? {};
  }

  /** Cursor takes a prompt sent while a turn runs into that turn: it answers
   * the earlier prompt `cancelled` at once and carries on with the new one. */
  get canSteer() {
    return true;
  }

  /** Whether Cursor reopens a saved session (`session/load`). */
  get canLoad() {
    return this.capabilities.loadSession === true;
  }

  /** Whether Cursor offers its sign-in. */
  get offersLogin() {
    return (Array.isArray(this.info?.authMethods) ? this.info.authMethods : []).some((method) => method?.id === CURSOR_LOGIN);
  }

  /** Calls `listener` with each `session/update` for `sessionId`. */
  onSession(sessionId, listener) {
    this.sessionListeners.set(sessionId, listener);
    return () => {
      if (this.sessionListeners.get(sessionId) === listener) this.sessionListeners.delete(sessionId);
    };
  }

  /** Calls `listener` once with the reason when the connection ends. */
  onClose(listener) {
    if (this.closed) {
      listener(this.closed, this.stopped);
      return () => {};
    }
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  request(method, params, timeoutMs) {
    if (this.closed) return Promise.reject(new Error(this.closed));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs &&
        setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`${TITLE} did not answer ${method} in time`));
        }, timeoutMs);
      const settle = (done) => (value) => {
        clearTimeout(timer);
        done(value);
      };
      this.pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method, params) {
    if (!this.closed) this.write({ jsonrpc: "2.0", method, params });
  }

  write(message) {
    this.process.write(`${JSON.stringify(message)}\n`).catch((error) => {
      this.close(`Could not write to ${TITLE}: ${errorText(error)}`);
    });
  }

  receive(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return; // Not a protocol message, such as a stray log line.
    }
    if (typeof message?.method === "string") {
      const params = message.params ?? {};
      if (message.method === "session/update" && params.update)
        this.sessionListeners.get(params.sessionId)?.(params.update);
      if (message.id !== undefined && message.id !== null)
        this.write({ jsonrpc: "2.0", id: message.id, ...this.answer(message.method, params) });
      return;
    }
    const waiter = this.pending.get(message?.id);
    if (!waiter) return;
    this.pending.delete(message.id);
    if (message.error) {
      const error = new Error(errorText(message.error));
      error.code = message.error.code;
      waiter.reject(error);
    } else waiter.resolve(message.result);
  }

  /** Answers a request Cursor makes of Buzz. Its own extensions (questions,
   * plans, todos) are declined, so Cursor falls back to what it does
   * without them: a permission prompt, a plan file, its own todos. */
  answer(method, params) {
    if (method === "session/request_permission") {
      const result = permissionAnswer(params, this.permissionMode(params.sessionId));
      if (declinedBy(params, result)) this.onDeclined?.(params.sessionId);
      return { result };
    }
    return { error: { code: -32601, message: `Method not supported: ${method} (-32601)` } };
  }

  close(reason) {
    if (this.closed) return;
    this.closed = reason;
    for (const waiter of this.pending.values()) waiter.reject(new Error(reason));
    this.pending.clear();
    this.sessionListeners.clear();
    for (const listener of this.closeListeners) listener(reason, this.stopped);
    this.closeListeners.clear();
  }

  /** Ends the connection and stops the process and its children. */
  stop() {
    this.stopped = true;
    this.close(`${TITLE} was stopped`);
    return this.process?.kill().catch(() => {}) ?? Promise.resolve();
  }
}
