// What Cursor offers on this computer and whether it is signed in: the
// models with their thinking levels, the account and team it is signed in
// as, and the readiness Buzz shows in Settings → Agent setup. Read with a
// short-lived Cursor process that opens no session. Signing in runs
// Cursor's own sign-in, in the browser.
import { AcpConnection } from "../acp/connection.js";
import { accountOf, effortLabel, errorText, extrasOf, needsSignIn, thinkingOf } from "../acp/protocol.js";
import { CURSOR_LOGIN, LOGOUT_COMMAND, SIGN_IN_TIMEOUT_MS, START_TIMEOUT_MS, STATUS_COMMAND, TITLE } from "../constants.js";
import { CONFIG_DIR } from "../acp/connection.js";
import { DEFAULTS } from "../config.js";

const CHECKING = Object.freeze({ readiness: "checking", models: [], loading: true });
const SIGN_IN = "Sign in to Cursor";
const SIGN_IN_HOW = "Sign in with your Cursor account, or run cursor-agent login in a terminal, then check again.";
const LOGIN_URL = /https:\/\/cursor\.com\/\S+/;
/** Cursor's extension that lists every model with its options. */
const LIST_MODELS = "cursor/list_available_models";
/** The model a session starts on when neither the agent nor this device
 * chose one: Cursor's own default, Auto. */
const CURSOR_DEFAULT = "auto-smart";

export class Catalog {
  constructor(host, notify) {
    this.host = host;
    this.notify = notify;
    /** Replaced, never changed, so it can be a snapshot. */
    this.state = CHECKING;
    this.reading = undefined;
    this.signingIn = undefined;
    this.started = false;
  }

  snapshot = () => this.state;

  set(change) {
    this.state = Object.freeze({ ...this.state, ...change });
    this.notify();
  }

  /** Reads the catalog the first time anyone asks for it. */
  ensure() {
    if (!this.started) void this.check();
    return this.reading ?? Promise.resolve(this.state);
  }

  /** Reads it again; one read runs at a time. */
  check() {
    this.started = true;
    if (this.reading) return this.reading;
    if (!this.state.loading) this.set({ readiness: "checking", loading: true });
    this.reading = this.read()
      .then(
        (found) => found,
        (error) => ({
          readiness: "attention",
          attentionLabel: `Set up ${TITLE}`,
          attentionDescription: errorText(error),
          error: errorText(error),
          models: [],
        }),
      )
      .then((state) => {
        this.state = Object.freeze({
          ...state,
          loading: false,
          signingIn: Boolean(this.signingIn),
          // Why the last sign-in failed, until one works.
          ...(this.state.signInError && state.readiness !== "ready" ? { signInError: this.state.signInError } : {}),
        });
        this.reading = undefined;
        this.notify();
        return this.state;
      });
    return this.reading;
  }

  /** The models, waiting for a read only when there are none yet. */
  async models() {
    const state = this.state.models.length ? this.state : await this.ensure();
    if (!state.models.length) throw new Error(state.error ?? `${TITLE} offered no models`);
    return state.models;
  }

  /** The model a session runs on when nothing chose one, once read. */
  async defaultModel() {
    const state = this.state.models.length ? this.state : await this.ensure().catch(() => this.state);
    return state.default;
  }

  /** What `model` starts on by Cursor's defaults: its thinking level,
   * context window and Fast. */
  modelDefaults(model) {
    const entry = this.state.models.find((item) => item.id === model);
    return entry ? { effort: entry.effort, context: entry.context?.default, fast: entry.fast?.default } : {};
  }

  async read() {
    const cwd = await this.host.resolveDirectory(DEFAULTS.workspace);
    const connection = await AcpConnection.start(this.host, { cwd });
    try {
      let listed;
      try {
        listed = await connection.request(LIST_MODELS, {}, START_TIMEOUT_MS);
      } catch (error) {
        if (connection.closed || !needsSignIn(error)) throw error;
        return {
          readiness: "attention",
          attentionLabel: SIGN_IN,
          attentionDescription: SIGN_IN_HOW,
          error: `${SIGN_IN} to choose a model.`,
          canSignIn: connection.offersLogin,
          signedOut: true,
          models: [],
        };
      }
      const models = modelsOf(listed);
      if (!models.length) throw new Error(`${TITLE} offered no models`);
      const account = await this.account();
      return {
        readiness: "ready",
        models,
        default: models.some((model) => model.id === CURSOR_DEFAULT) ? CURSOR_DEFAULT : models[0].id,
        canSignIn: connection.offersLogin,
        canSwitch: connection.offersLogin && typeof this.host.runCommand === "function",
        ...(account ? { account } : {}),
      };
    } finally {
      void connection.stop();
    }
  }

  /** Who is signed in: as Cursor saved it in this harness's settings once it
   * started signed in, else as `cursor-agent status` says, which can take
   * longer than Buzz lets a command run on a busy computer. */
  async account() {
    const saved = await this.savedAccount();
    if (saved) return saved;
    if (typeof this.host.runCommand !== "function") return undefined;
    const output = await this.host.runCommand(STATUS_COMMAND).catch(() => null);
    const found = accountOf(output);
    return found?.signedIn ? { email: found.email, ...(found.team ? { team: found.team } : {}) } : undefined;
  }

  async savedAccount() {
    if (typeof this.host.readFile !== "function") return undefined;
    try {
      const config = JSON.parse(new TextDecoder().decode(await this.host.readFile(`${CONFIG_DIR}/cli-config.json`)));
      const { email, teamName } = config?.authInfo ?? {};
      return typeof email === "string" && email
        ? { email, ...(typeof teamName === "string" && teamName ? { team: teamName } : {}) }
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** Signs in with a Cursor account in the browser, as `cursor-agent login`
   * does, then reads the catalog again. With `switching`, the signed-in
   * account is signed out first, so another one can sign in. Cursor keeps
   * the sign-in in the system keychain, for every later start, the
   * terminal's included. */
  signIn({ switching = false } = {}) {
    if (this.signingIn) return this.signingIn;
    this.set({ signingIn: true, signInError: undefined, signInUrl: undefined });
    this.signingIn = (async () => {
      let connection;
      try {
        if (switching) {
          if ((await this.host.runCommand(LOGOUT_COMMAND).catch(() => null)) === null)
            throw new Error("Could not sign out of Cursor. Run cursor-agent logout in a terminal, then sign in again.");
        }
        const cwd = await this.host.resolveDirectory(DEFAULTS.workspace);
        connection = await AcpConnection.start(this.host, { cwd });
        if (!connection.offersLogin) throw new Error("This Cursor CLI does not offer sign-in.");
        await connection.request("authenticate", { methodId: CURSOR_LOGIN }, SIGN_IN_TIMEOUT_MS);
        this.set({ signInUrl: undefined });
      } catch (error) {
        // Cursor names the page to open when it could not open a browser.
        const url = LOGIN_URL.exec(errorText(error))?.[0];
        this.set(url ? { signInUrl: url, signInError: "Open Cursor's sign-in page to finish." } : { signInError: errorText(error) });
      } finally {
        void connection?.stop();
        this.signingIn = undefined;
        this.set({ signingIn: false });
      }
      return this.check();
    })();
    return this.signingIn;
  }
}

/** `cursor/list_available_models`, as the catalog keeps it: each model with
 * its thinking levels and the one it starts on. */
export function modelsOf(listed) {
  return (Array.isArray(listed?.models) ? listed.models : [])
    .filter((model) => typeof model?.value === "string" && model.value)
    .map((model) => {
      const { levels, current } = thinkingOf(model.configOptions);
      const extras = extrasOf(model.configOptions);
      return {
        id: model.value,
        label: typeof model.name === "string" && model.name ? model.name : model.value,
        efforts: levels.map((level) => ({ id: level.id, label: effortLabel(level.id) })),
        ...(current ? { effort: current } : {}),
        ...(extras.context ? { context: { default: extras.context.current, max: extras.context.max } } : {}),
        ...(extras.fast ? { fast: { default: extras.fast.current } } : {}),
      };
    });
}
