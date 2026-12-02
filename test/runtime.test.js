import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_LIVE_SESSIONS } from "../src/constants.js";
import { COMPACT_PROMPT, PLAN_NUDGE, SILENCE_MS, TOOL_SILENCE_MS } from "../src/runtime/conversation.js";
import { Runtime } from "../src/runtime/runtime.js";
import { fakeAgents, fakeKit, fakeStorage, mention } from "./fake-buzz.js";
import { fakeCursor, fakeHostFor, tick } from "./fake-cursor.js";

const TYPE = "local.cursor-acp/cursor-acp";
let runtimes = [];

function setup({ script = {}, storage = fakeStorage(), kit = fakeKit(), files } = {}) {
  const cursor = fakeCursor(script);
  const host = fakeHostFor(cursor, { files });
  const agents = fakeAgents({ kit, storage });
  const runtime = new Runtime({ agents, host, typeKey: TYPE });
  runtimes.push(runtime);
  return { runtime, cursor, host, agents, kit, storage, script };
}

const settle = async (message) => {
  await tick(20);
  return message.done();
};
const calls = (cursor, method) => cursor.state.calls.filter((call) => call.method === method);
const value = (session, id) =>
  id === "mode" ? session.mode : id === "model" ? session.model : session.params.find((option) => option.id === id)?.currentValue;
/** The agent processes: the catalog's own reads leave them out. */
const agentProcesses = (cursor) => cursor.state.processes.filter((process) => process.options.args?.includes("acp") && process.options.agentCredential);

afterEach(() => {
  for (const runtime of runtimes) runtime.dispose();
  runtimes = [];
  vi.useRealTimers();
});

describe("a mention", () => {
  it("runs one turn in a new session, with Buzz's tools and system prompt at its start", async () => {
    const { runtime, cursor, host, kit } = setup();
    const message = mention("hello", { config: { instructions: "Review PRs" } });
    await runtime.run(message.delivery);
    expect(await settle(message)).toEqual({ ok: true });
    expect(message.seen.acknowledged).toBe(1);
    expect(message.seen.steps).toContain("send");
    const session = cursor.state.sessions.get("s1");
    expect(session.mcp).toBe(host.servers.at(-1).url);
    expect(session.prompts[0]).toMatch(/^<buzz-system-prompt>\nsystem: Review PRs\n<\/buzz-system-prompt>\n\ncontext\n<buzz-event>\nhello/);
    expect(value(session, "mode")).toBe("agent");
    expect(kit.tools).toHaveBeenCalled();
    // Bypass runs every command; Cursor keeps this harness's settings apart.
    const [agent] = agentProcesses(cursor);
    expect(agent.options.args).toEqual(["--force", "acp"]);
    expect(agent.options.env).toMatchObject({ CURSOR_CONFIG_DIR: "/home/test/.cursor/buzz-acp", CURSOR_API_KEY: null });
  });

  it("continues the thread's session, with the system prompt only once, and saves it", async () => {
    const { runtime, cursor, storage } = setup();
    for (const text of ["one", "two"]) {
      const message = mention(text, { root: "t1" });
      await runtime.run(message.delivery);
      await settle(message);
    }
    expect(cursor.state.sessions.size).toBe(1);
    expect(cursor.state.sessions.get("s1").prompts[1]).toMatch(/^context\n<buzz-event>\ntwo/);
    await runtime.records.flush();
    const own = JSON.parse(storage.data.get(`${TYPE}/agent-1`));
    expect(own.conversations["c1/t1"]).toMatchObject({ sessionId: "s1", cursor: JSON.stringify({ seen: 2 }), where: "#general" });
  });

  it("runs each conversation in a process of its own, so their models don't mix", async () => {
    const { runtime, cursor } = setup();
    const one = mention("one", { root: "a", model: "gpt-5.5" });
    await runtime.run(one.delivery);
    await settle(one);
    const two = mention("two", { root: "b", model: "claude-opus-4-8" });
    await runtime.run(two.delivery);
    await settle(two);
    expect(agentProcesses(cursor)).toHaveLength(2);
    expect(value(cursor.state.sessions.get("s1"), "model")).toBe("gpt-5.5");
    expect(value(cursor.state.sessions.get("s2"), "model")).toBe("claude-opus-4-8");
  });

  it("runs on Cursor's default model, the device default, or a per-message pick", async () => {
    const { runtime, cursor } = setup();
    const run = async (text, options) => {
      const message = mention(text, { root: "t", ...options });
      await runtime.run(message.delivery);
      await settle(message);
    };
    const session = () => cursor.state.sessions.get("s1");
    await run("one");
    expect(value(session(), "model")).toBe("auto-smart");
    await runtime.defaults.save({ model: "gpt-5.5", effort: "high" });
    await run("two");
    expect([value(session(), "model"), value(session(), "reasoning")]).toEqual(["gpt-5.5", "high"]);
    await run("three", { model: "claude-opus-5-5" });
    expect(value(session(), "model")).toBe("claude-opus-5-5");
    expect(value(session(), "effort")).toBe("medium");
  });

  it("moves a thinking level to the nearest one a new model has", async () => {
    const { runtime, cursor } = setup();
    const run = async (config) => {
      const message = mention("x", { root: "t", config });
      await runtime.run(message.delivery);
      await settle(message);
      return cursor.state.sessions.get("s1");
    };
    // Max on a model that tops out at Extra high, as Cursor names it there.
    let session = await run({ model: "gpt-5.5", effort: "max" });
    expect(value(session, "reasoning")).toBe("extra-high");
    // Off on a model with a thinking switch and an effort.
    session = await run({ model: "claude-opus-4-8", effort: "none" });
    expect([value(session, "thinking"), value(session, "effort")]).toEqual(["false", "high"]);
    session = await run({ model: "claude-opus-4-8", effort: "xhigh" });
    expect([value(session, "thinking"), value(session, "effort")]).toEqual(["true", "xhigh"]);
    // Automatic: the model's own default.
    session = await run({ model: "claude-opus-5-5", effort: "" });
    expect(value(session, "effort")).toBe("medium");
  });

  it("refuses a synced model Cursor doesn't offer instead of swapping it", async () => {
    const { runtime, kit } = setup();
    const message = mention("x", { config: { model: "gpt-9" }, synced: { model: "gpt-9" } });
    await runtime.run(message.delivery);
    const result = await settle(message);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/synced model "gpt-9" isn't offered/);
    expect(kit.replies[0]).toMatchObject({ options: { notifyOwner: true } });
  });

  it("keeps the session when instructions or memory change, telling it the new ones, as Buzz's Claude does", async () => {
    const { runtime, cursor, kit } = setup();
    const run = async (config) => {
      const message = mention("x", { root: "t", config });
      await runtime.run(message.delivery);
      await settle(message);
    };
    await run({});
    await run({ instructions: "New role" });
    await run({ instructions: "New role" });
    // Memory changed: Buzz's system prompt does.
    kit.systemPrompt.mockImplementation(async () => "system: New role\nmemory: likes tests");
    await run({ instructions: "New role" });
    expect(cursor.state.sessions.size).toBe(1);
    const prompts = cursor.state.sessions.get("s1").prompts;
    expect(prompts[0]).toMatch(/^<buzz-system-prompt>\nsystem\n/);
    expect(prompts[1]).toMatch(/^<buzz-system-prompt updated="true">\nYour Buzz instructions changed\. These replace the earlier ones in this session:\n\nsystem: New role\n<\/buzz-system-prompt>\n\ncontext/);
    expect(prompts[2]).toMatch(/^context/);
    expect(prompts[3]).toMatch(/memory: likes tests/);
  });

  it("starts a new session in another workspace", async () => {
    const { runtime, cursor } = setup();
    for (const workspace of ["~/.buzz", "~/elsewhere"]) {
      const message = mention("x", { root: "t", config: { workspace } });
      await runtime.run(message.delivery);
      await settle(message);
    }
    expect(cursor.state.sessions.size).toBe(2);
  });

  it("uses each model's largest context or Fast when chosen, and its own defaults otherwise", async () => {
    const { runtime, cursor } = setup();
    const run = async (config) => {
      const message = mention("x", { root: "t", config: { model: "claude-opus-5-5", ...config } });
      await runtime.run(message.delivery);
      await settle(message);
      return cursor.state.sessions.get("s1");
    };
    let session = await run({ context: "max", fast: "on" });
    expect([value(session, "context"), value(session, "fast")]).toEqual(["1m", "true"]);
    session = await run({});
    expect([value(session, "context"), value(session, "fast")]).toEqual(["300k", "false"]);
    const { turns } = await runtime.transcript("agent-1", "c1/t");
    expect(turns[0].config).toEqual(["Claude Opus 5.5", "Medium thinking", "1M context", "Fast", "Bypass permissions"]);
  });

  it("reloads the session in a new process when the permission mode changes", async () => {
    const { runtime, cursor } = setup();
    for (const mode of ["bypassPermissions", "auto", "acceptEdits"]) {
      const message = mention("x", { root: "t", config: { mode } });
      await runtime.run(message.delivery);
      expect(await settle(message)).toEqual({ ok: true });
    }
    expect(agentProcesses(cursor).map((process) => process.options.args)).toEqual([["--force", "acp"], ["--auto-review", "acp"], ["acp"]]);
    expect(cursor.state.sessions.get("s1").loads).toBe(2);
    expect(cursor.state.sessions.size).toBe(1);
  });
});

describe("mid-turn messages and Stop", () => {
  it("steers a message into the running turn, which ends with that prompt's answer", async () => {
    const { runtime, cursor, script } = setup();
    const { prompt, turns } = cursor.hanging();
    script.prompt = prompt;
    const first = mention("count", { root: "t" });
    await runtime.run(first.delivery);
    await tick(20);
    const second = mention("and banana", { root: "t" });
    await runtime.run(second.delivery);
    await tick(20);
    const session = cursor.state.sessions.get("s1");
    expect(session.steered?.[0]).toMatch(/<new-message-arrived-while-you-were-working>\nand banana/);
    expect(first.seen.superseded).toBe(1);
    expect(second.seen.acknowledged).toBe(1);
    // The first prompt was answered `cancelled` at once; the turn runs on.
    expect(runtime.sessionState({ key: "agent-1", config: first.delivery.config }, { channelId: "c1", root: "t" })).toBe("active");
    turns[0].finish();
    expect(await first.done()).toEqual({ ok: true });
    expect(await second.done()).toEqual({ ok: true });
  });

  it("queues a message that picks another model", async () => {
    const { runtime, cursor, script } = setup();
    const { prompt, turns } = cursor.hanging();
    script.prompt = prompt;
    const first = mention("one", { root: "t" });
    await runtime.run(first.delivery);
    await tick(20);
    const second = mention("two", { root: "t", model: "gpt-5.5" });
    await runtime.run(second.delivery);
    await tick(20);
    expect(cursor.state.sessions.get("s1").steered).toBeUndefined();
    turns[0].finish();
    await first.done();
    await tick(20);
    turns[1].finish();
    expect(await second.done()).toEqual({ ok: true });
  });

  it("stops the running turn", async () => {
    const { runtime, cursor, script } = setup();
    script.prompt = cursor.hanging().prompt;
    const message = mention("long");
    await runtime.run(message.delivery);
    await tick(20);
    await message.delivery.stop();
    expect(await message.done()).toEqual({ ok: true, stopped: true });
  });

  it("ends a turn Cursor's lost connection left hanging, and says why", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { runtime, cursor, script, kit } = setup();
    script.prompt = (params, { update }) => {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK\n\nError: RetriableError: WritableIterable is closed" } });
      return new Promise(() => {});
    };
    const message = mention("x");
    await runtime.run(message.delivery);
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(60_000 + 15_000 + 100);
    const result = await message.done();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/lost its connection mid-turn \(RetriableError: WritableIterable is closed\)/);
    expect(calls(cursor, "session/cancel")).toHaveLength(1);
    expect(agentProcesses(cursor)[0].killed).toBe(true);
    expect(kit.replies[0].text).toMatch(/^Cursor \(ACP\) could not finish/);
  });
});

describe("a turn Cursor goes silent in", () => {
  const silent = (params, { update }) => {
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
    return new Promise(() => {});
  };

  it("is ended and reported, and the next message reloads the session", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const { runtime, cursor, script, kit } = setup();
    script.prompt = silent;
    const message = mention("x", { root: "t" });
    await runtime.run(message.delivery);
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 60_000);
    expect(calls(cursor, "session/cancel")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(60_000 + 30_000 + 15_000 + 100);
    const result = await message.done();
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/^Cursor stopped responding: nothing for 10 minutes/) });
    expect(calls(cursor, "session/cancel")).toHaveLength(1);
    expect(agentProcesses(cursor)[0].killed).toBe(true);
    expect(kit.replies[0].text).toMatch(/could not finish: Cursor stopped responding/);
    script.prompt = undefined;
    const again = mention("y", { root: "t" });
    await runtime.run(again.delivery);
    await vi.advanceTimersByTimeAsync(100);
    expect(await again.done()).toEqual({ ok: true });
    expect(cursor.state.sessions.get("s1").loads).toBe(1);
  });

  it("waits longer while a tool is running", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const { runtime, cursor, script } = setup();
    script.prompt = (params, { update }) => {
      update({ sessionUpdate: "tool_call", toolCallId: "b", kind: "execute", status: "pending", rawInput: {} });
      update({ sessionUpdate: "tool_call_update", toolCallId: "b", status: "in_progress" });
      return new Promise(() => {});
    };
    const message = mention("build it");
    await runtime.run(message.delivery);
    await vi.advanceTimersByTimeAsync(SILENCE_MS * 2);
    expect(calls(cursor, "session/cancel")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(TOOL_SILENCE_MS);
    expect(calls(cursor, "session/cancel")).toHaveLength(1);
  });

  it("is never ended while Cursor keeps reporting", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const { runtime, cursor, script } = setup();
    let say;
    script.prompt = (params, { update }) => {
      say = () => update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "." } });
      return new Promise(() => {});
    };
    const message = mention("long");
    await runtime.run(message.delivery);
    for (let minute = 0; minute < 30; minute += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
      say();
    }
    expect(calls(cursor, "session/cancel")).toHaveLength(0);
  });
});

describe("your own MCP servers", () => {
  it("are disabled for agents, in the plugin's own Cursor data folder", async () => {
    const files = {
      "/home/test/.cursor/mcp.json": JSON.stringify({ mcpServers: { slack: {}, linear: {}, buzz: {} } }),
      "/home/test/repo/.git/HEAD": "ref: refs/heads/main",
    };
    const { runtime, cursor, host } = setup({ files });
    for (const [root, workspace] of [["a", "~/.buzz"], ["b", "~/repo/app"], ["c", "~/.buzz"]]) {
      const message = mention("x", { root, config: { workspace } });
      await runtime.run(message.delivery);
      await settle(message);
    }
    // Once per workspace, keyed as Cursor keys it (a repository by its root);
    // Buzz's own server stays.
    expect(host.saved).toEqual([
      { key: "home-test-buzz", names: ["linear", "slack"] },
      { key: "home-test-repo", names: ["linear", "slack"] },
    ]);
    expect(agentProcesses(cursor)[0].options.env.CURSOR_DATA_DIR).toBe("/home/test/.cursor/buzz-acp");
  });
});

describe("permissions", () => {
  const ask = (emit, sessionId, id, toolCall, options) =>
    emit({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId, toolCall, options } });
  const OPTIONS = [
    { optionId: "allow-once", kind: "allow_once" },
    { optionId: "allow-always", kind: "allow_always" },
    { optionId: "reject-once", kind: "reject_once" },
  ];
  const answerTo = (cursor, id) => cursor.state.calls.find((call) => call.id === id && call.result)?.result.outcome;

  it("allows once, never always, and skips the questions Cursor asks", async () => {
    const script = {};
    const { runtime, cursor } = setup({ script });
    script.prompt = async (params, { emit }) => {
      ask(emit, params.sessionId, 901, { toolCallId: "c", kind: "execute", title: "`make`" }, OPTIONS);
      ask(emit, params.sessionId, 902, { toolCallId: "q", kind: "think", title: "Which?" }, [
        { optionId: "a", kind: "allow_once" },
        { optionId: "__ask_question_skip__", kind: "reject_once" },
      ]);
      await tick(10);
      return { stopReason: "end_turn" };
    };
    const message = mention("x", { config: { mode: "acceptEdits" } });
    await runtime.run(message.delivery);
    expect(await settle(message)).toEqual({ ok: true });
    expect(answerTo(cursor, 901)).toEqual({ outcome: "selected", optionId: "allow-once" });
    expect(answerTo(cursor, 902)).toEqual({ outcome: "selected", optionId: "__ask_question_skip__" });
  });

  it("in Plan, declines what would change something, and asks for the plan once when that ended the turn", async () => {
    const script = {};
    const { runtime, cursor, host } = setup({ script });
    let asked = 0;
    script.prompt = async (params, { emit }) => {
      asked += 1;
      if (asked === 1) {
        ask(emit, params.sessionId, 900, { toolCallId: "c", kind: "execute", title: "`touch x`" }, OPTIONS);
        await tick(10);
        return { stopReason: "end_turn" };
      }
      await host.servers.at(-1).handler({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "send", arguments: { text: "Plan: …" } } });
      return { stopReason: "end_turn" };
    };
    const message = mention("make x", { root: "t", config: { mode: "plan" } });
    await runtime.run(message.delivery);
    expect(await settle(message)).toEqual({ ok: true });
    expect(answerTo(cursor, 900)).toEqual({ outcome: "selected", optionId: "reject-once" });
    const session = cursor.state.sessions.get("s1");
    expect(value(session, "mode")).toBe("plan");
    expect(session.prompts[0]).toMatch(/<plan-mode>/);
    expect(session.prompts[1]).toBe(PLAN_NUDGE);
    expect(session.prompts).toHaveLength(2);
  });
});

describe("failures", () => {
  it("reports a failed turn to the owner and keeps the session", async () => {
    const script = {
      prompt: () => {
        throw new Error("Usage limit reached");
      },
    };
    const { runtime, kit, cursor } = setup({ script });
    const message = mention("x");
    await runtime.run(message.delivery);
    expect(await settle(message)).toEqual({ ok: false, error: "Usage limit reached" });
    expect(kit.replies[0].text).toBe("Cursor (ACP) could not finish: Usage limit reached");
    expect(cursor.state.sessions.size).toBe(1);
  });

  it("explains a missing Cursor CLI", async () => {
    const { runtime, host } = setup();
    host.spawn = async () => {
      throw new Error("program not found");
    };
    const message = mention("x");
    await runtime.run(message.delivery);
    expect((await settle(message)).error).toMatch(/needs Cursor's CLI.*curl https:\/\/cursor\.com\/install -fsS \| bash/);
  });

  it("recovers a turn whose process died before Cursor began, by reloading the session", async () => {
    let crash = true;
    const script = {
      prompt: (params, { session, state }) => {
        if (crash && session.prompts.length === 2) {
          crash = false;
          agentProcesses({ state }).at(-1).crash(1);
          return new Promise(() => {});
        }
        return { stopReason: "end_turn" };
      },
    };
    const { runtime, cursor } = setup({ script });
    for (const text of ["one", "two"]) {
      const message = mention(text, { root: "t" });
      await runtime.run(message.delivery);
      expect(await settle(message)).toEqual({ ok: true });
    }
    expect(agentProcesses(cursor)).toHaveLength(2);
    expect(calls(cursor, "session/load")).toHaveLength(1);
  });

  it("starts a new session, with the system prompt, when the saved one is gone", async () => {
    const storage = fakeStorage();
    storage.data.set(`${TYPE}/agent-1`, JSON.stringify({ v: 1, conversations: { c1: { sessionId: "gone", at: 1 } } }));
    const { runtime, cursor } = setup({ storage });
    const message = mention("x");
    await runtime.run(message.delivery);
    expect(await settle(message)).toEqual({ ok: true });
    expect(cursor.state.sessions.get("s1").prompts[0]).toMatch(/^<buzz-system-prompt>/);
  });

  it("keeps the saved session when reloading fails for another reason than its loss", async () => {
    const storage = fakeStorage();
    storage.data.set(`${TYPE}/agent-1`, JSON.stringify({ v: 1, conversations: { c1: { sessionId: "kept", at: 1 } } }));
    const script = { "session/load": () => Promise.reject(Object.assign(new Error("timed out"), { code: -32603 })) };
    const { runtime } = setup({ script, storage });
    const message = mention("x", { config: { scope: "channel" } });
    await runtime.run(message.delivery);
    expect(await settle(message)).toEqual({ ok: false, error: "timed out" });
    await runtime.records.flush();
    expect(JSON.parse(storage.data.get(`${TYPE}/agent-1`)).conversations.c1.sessionId).toBe("kept");
  });

  it("stops quietly, without a failure reply, when the agent is removed mid-turn", async () => {
    const { runtime, cursor, script, agents, kit } = setup();
    script.prompt = cursor.hanging().prompt;
    const message = mention("long");
    await runtime.run(message.delivery);
    await tick(20);
    agents.running.length = 0;
    runtime.sync();
    expect(await message.done()).toEqual({ ok: true, stopped: true });
    await tick();
    expect(kit.replies).toHaveLength(0);
    expect(agentProcesses(cursor)[0].killed).toBe(true);
  });
});

describe("session controls", () => {
  it("New session forgets the session and stops its process; the next message starts another", async () => {
    const { runtime, cursor, storage } = setup();
    const message = mention("x", { root: "t" });
    await runtime.run(message.delivery);
    await settle(message);
    const agent = { key: "agent-1", config: message.delivery.config };
    await runtime.control(agent, { channelId: "c1", root: "t" }, "new");
    await runtime.records.flush();
    expect(JSON.parse(storage.data.get(`${TYPE}/agent-1`)).conversations["c1/t"]).toBeUndefined();
    expect(agentProcesses(cursor)[0].killed).toBe(true);
    const again = mention("y", { root: "t" });
    await runtime.run(again.delivery);
    await settle(again);
    expect(runtime.agents.get("agent-1").records["c1/t"].sessionId).toBe("s2");
  });

  it("compacts by starting a new session from the session's own summary", async () => {
    const script = {};
    const { runtime, cursor } = setup({ script });
    script.prompt = (params, { update, session }) => {
      if (session.prompts.at(-1) === COMPACT_PROMPT)
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "We fixed the login bug." } });
      return new Promise((resolve) => setTimeout(() => resolve({ stopReason: "end_turn" }), 2));
    };
    const message = mention("x", { root: "t" });
    await runtime.run(message.delivery);
    await settle(message);
    await runtime.control({ key: "agent-1", config: message.delivery.config }, { channelId: "c1", root: "t" }, "compact");
    expect(cursor.state.sessions.get("s1").prompts.at(-1)).toBe(COMPACT_PROMPT);
    const next = mention("and now?", { root: "t" });
    await runtime.run(next.delivery);
    await settle(next);
    const fresh = cursor.state.sessions.get("s2").prompts[0];
    expect(fresh).toMatch(/^<buzz-system-prompt>\nsystem\n<\/buzz-system-prompt>\n\n<previous-session-summary>\nWe fixed the login bug.\n<\/previous-session-summary>\n\ncontext/);
    // The new session continues from what the old one had seen.
    expect(next.delivery).toBeDefined();
    expect(runtime.agents.get("agent-1").records["c1/t"]).toMatchObject({ sessionId: "s2", cursor: JSON.stringify({ seen: 2 }) });
    expect(runtime.agents.get("agent-1").records["c1/t"].summary).toBeUndefined();
  });

  it("reports state and refuses to compact while busy", async () => {
    const { runtime, cursor, script } = setup();
    const { prompt, turns } = cursor.hanging();
    script.prompt = prompt;
    const message = mention("x", { root: "t" });
    await runtime.run(message.delivery);
    await tick(20);
    const agent = { key: "agent-1", config: message.delivery.config };
    const place = { channelId: "c1", root: "t" };
    expect(runtime.sessionState(agent, place)).toBe("active");
    await expect(runtime.control(agent, place, "compact")).rejects.toThrow(/Wait for the active turn/);
    turns[0].finish();
    await message.done();
    await tick();
    expect(runtime.sessionState(agent, place)).toBe("idle");
  });
});

describe("resources", () => {
  it("stops an idle session's process and MCP server, then reloads the session", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { runtime, host, cursor } = setup();
    const message = mention("x", { root: "t" });
    await runtime.run(message.delivery);
    await vi.advanceTimersByTimeAsync(50);
    await message.done();
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 10);
    expect(host.servers.at(-1).open).toBe(false);
    expect(agentProcesses(cursor)[0].killed).toBe(true);
    const again = mention("y", { root: "t" });
    await runtime.run(again.delivery);
    await vi.advanceTimersByTimeAsync(50);
    expect(await again.done()).toEqual({ ok: true });
    expect(calls(cursor, "session/load")).toHaveLength(1);
    expect(cursor.state.sessions.get("s1").prompts[1]).toMatch(/^context/);
  });

  it(`keeps at most ${MAX_LIVE_SESSIONS} sessions open, stopping the least recently used`, async () => {
    const { runtime, cursor } = setup();
    for (let index = 0; index <= MAX_LIVE_SESSIONS; index += 1) {
      const message = mention(`m${index}`, { root: `t${index}` });
      await runtime.run(message.delivery);
      await settle(message);
    }
    expect(runtime.live.size).toBe(MAX_LIVE_SESSIONS);
    const processes = agentProcesses(cursor);
    expect(processes[0].killed).toBe(true);
    expect(processes.filter((process) => !process.killed)).toHaveLength(MAX_LIVE_SESSIONS);
  });
});

describe("standalone turns", () => {
  it("runs a timer in a one-off session, stops its process, and records its usage", async () => {
    const { runtime, cursor, host } = setup();
    const { delivery } = mention("unused");
    const result = await runtime.runOnce({ delivery, key: "timer/1", signal: new AbortController().signal, prompt: async () => "tick" });
    expect(result).toEqual({ ok: true });
    expect(cursor.state.sessions.get("s1").prompts[0]).toBe("<buzz-system-prompt>\nsystem\n</buzz-system-prompt>\n\n<timer>tick</timer>");
    expect(agentProcesses(cursor)[0].killed).toBe(true);
    expect(host.servers.at(-1).open).toBe(false);
    const [usage] = await runtime.usage.read("agent-1", { since: 0 });
    expect(usage).toMatchObject({ id: "s1", wake: "timer/1", gaps: [] });
  });
});

describe("activity and usage", () => {
  it("records each turn's transcript, with posted messages, tools and the outcome", async () => {
    const script = {};
    const { runtime, host } = setup({ script });
    script.prompt = async (params, { update }) => {
      update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "look first" } });
      update({ sessionUpdate: "tool_call", toolCallId: "r", title: "Read File", kind: "read", status: "pending", rawInput: {} });
      update({ sessionUpdate: "tool_call_update", toolCallId: "r", title: "Read /w/README.md", rawInput: { path: "/w/README.md" } });
      update({ sessionUpdate: "tool_call_update", toolCallId: "r", status: "completed", rawOutput: { content: "# Hi" } });
      update({ sessionUpdate: "tool_call", toolCallId: "s", title: "MCP: tool", kind: "other", status: "pending", rawInput: {} });
      update({ sessionUpdate: "tool_call_update", toolCallId: "s", title: "buzz: send", rawInput: { providerIdentifier: "buzz", toolName: "send", args: { text: "Done!" } } });
      await tick(5);
      await host.servers.at(-1).handler({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "send", arguments: { text: "Done!" } } });
      return { stopReason: "end_turn" };
    };
    const message = mention("read it", { root: "t", config: { model: "claude-opus-5-5", effort: "high" } });
    await runtime.run(message.delivery);
    await settle(message);
    expect(message.seen.steps).toEqual(expect.arrayContaining(["Thinking", "Read", "send"]));
    const { turns } = await runtime.transcript("agent-1", "c1/t");
    expect(turns).toHaveLength(1);
    const [turn] = turns;
    expect(turn).toMatchObject({ channelId: "c1", threadRootId: "t", newSession: true, outcome: "ended" });
    expect(turn.config).toEqual(["Claude Opus 5.5", "High thinking", "300K context", "Bypass permissions"]);
    expect(turn.items.map((item) => item.type)).toEqual(["system", "prompt", "thought", "tool", "message"]);
    expect(turn.items[1].sections.map((section) => section.tag)).not.toContain("buzz-system-prompt");
    expect(turn.items[3]).toMatchObject({ title: "Read /w/README.md", kind: "read", status: "completed", output: "# Hi" });
    expect(turn.items[4]).toMatchObject({ text: "Done!", posted: true });
  });

  it("lists conversations for the Activity tab by their names", async () => {
    const { runtime } = setup();
    const message = mention("x", { root: "t" });
    await runtime.run(message.delivery);
    await settle(message);
    const rows = runtime.conversationRows("agent-1");
    expect(rows).toBe(runtime.conversationRows("agent-1"));
    expect(rows[0]).toMatchObject({ key: "c1/t", channelId: "c1", root: "t", where: "#general", status: "Idle" });
  });

  it("reports each turn as a model request by session, where it started, with tokens unknown", async () => {
    const { runtime } = setup();
    const message = mention("x", { root: "t", config: { model: "gpt-5.5" } });
    await runtime.run(message.delivery);
    await settle(message);
    const [session] = await runtime.usage.read("agent-1", { since: 0 });
    expect(session).toMatchObject({ id: "s1", channelId: "c1", root: "t", observations: [{ model: "gpt-5.5", tokens: {} }] });
  });
});

describe("readiness", () => {
  it("lists each model with its own thinking levels and default, and the account", async () => {
    const { runtime } = setup();
    const models = await runtime.models({ config: {} });
    expect(models.models.map((model) => model.id)).toEqual(["auto-smart", "claude-opus-5-5", "gpt-5.5", "claude-opus-4-8"]);
    const byId = Object.fromEntries(models.models.map((model) => [model.id, model]));
    expect(byId["auto-smart"].efforts).toEqual([]);
    expect(byId["gpt-5.5"].efforts.map((level) => level.id)).toEqual(["none", "low", "medium", "high", "xhigh"]);
    expect(byId["claude-opus-4-8"].efforts.map((level) => level.id)).toEqual(["off", "low", "medium", "high", "xhigh", "max"]);
    expect(byId["claude-opus-4-8"].effort).toBe("high");
    expect(runtime.catalog.snapshot()).toMatchObject({
      readiness: "ready",
      default: "auto-smart",
      account: { email: "dev@example.com", team: "Example" },
      canSwitch: true,
    });
  });

  it("reads the account from Cursor's saved settings without running a command", async () => {
    const files = { "/home/test/.cursor/buzz-acp/cli-config.json": JSON.stringify({ authInfo: { email: "a@b.example", teamName: "T" } }) };
    const { runtime, cursor } = setup({ files });
    await runtime.catalog.check();
    expect(runtime.catalog.snapshot().account).toEqual({ email: "a@b.example", team: "T" });
    expect(cursor.state.commands).not.toContain("status");
  });

  it("asks to sign in, signs in to Cursor, and switches accounts by signing out first", async () => {
    const { runtime, cursor } = setup();
    cursor.state.signedIn = false;
    await runtime.catalog.check();
    expect(runtime.catalog.snapshot()).toMatchObject({ readiness: "attention", attentionLabel: "Sign in to Cursor", canSignIn: true });
    await expect(runtime.models({ config: {} })).rejects.toThrow(/Sign in to Cursor/);
    await runtime.catalog.signIn();
    expect(calls(cursor, "authenticate")[0].params).toEqual({ methodId: "cursor_login" });
    expect(runtime.catalog.snapshot()).toMatchObject({ readiness: "ready", signingIn: false });
    await runtime.catalog.signIn({ switching: true });
    expect(cursor.state.commands).toContain("logout");
    expect(calls(cursor, "authenticate")).toHaveLength(2);
  });
});
