import { describe, expect, it, vi } from "vitest";
import { AcpConnection } from "../src/acp/connection.js";
import { fakeAdapter, fakeHost, NO_REPLY } from "./fake-host.js";

const initialized = {
  protocolVersion: 1,
  authMethods: [{ id: "cursor_login" }],
  agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} }, mcpCapabilities: { http: true } },
};

describe("AcpConnection", () => {
  it("starts with a scrubbed environment and its own settings, and completes the handshake", async () => {
    const adapter = fakeAdapter({ initialize: () => initialized });
    const host = fakeHost(adapter);
    const connection = await AcpConnection.start(host, { cwd: "/w", mode: "plan" });
    expect(host.spawned[0].id).toBe("cursor-agent");
    expect(host.spawned[0].options.args).toEqual(["acp"]);
    const { env } = host.spawned[0].options;
    // The person's own Cursor sign-in, never an API key; settings of its own.
    expect(env.CURSOR_API_KEY).toBeNull();
    expect(env.CURSOR_AUTH_TOKEN).toBeNull();
    expect(env.CURSOR_CONFIG_DIR).toBe("/home/test/.cursor/buzz-acp");
    expect(host.spawned[0].options.agentCredential).toBeUndefined();
    // Each model's thinking as its own option.
    expect(adapter.sent[0].params.clientCapabilities._meta).toEqual({ parameterizedModelPicker: true });
    expect(connection.canLoad).toBe(true);
    expect(connection.offersLogin).toBe(true);
  });

  it("runs Bypass with --force and Auto with Cursor's reviewer", async () => {
    for (const [mode, args] of [
      ["bypassPermissions", ["--force", "acp"]],
      ["auto", ["--auto-review", "acp"]],
      ["acceptEdits", ["acp"]],
    ]) {
      const host = fakeHost(fakeAdapter({ initialize: () => initialized }));
      await AcpConnection.start(host, { cwd: "/w", mode });
      expect(host.spawned[0].options.args).toEqual(args);
    }
  });

  it("binds the agent's credential when the host offers it", async () => {
    const adapter = fakeAdapter({ initialize: () => initialized });
    const actAs = vi.fn(async () => {});
    const host = fakeHost(adapter);
    const spawn = host.spawn;
    host.spawn = async (...args) => Object.assign(await spawn(...args), { actAs });
    await AcpConnection.start(host, { cwd: "/w", agent: { pubkey: "p", relay: "wss://r" } });
    expect(host.spawned[0].options.agentCredential).toBe(true);
    expect(actAs).toHaveBeenCalledWith({ pubkey: "p", relay: "wss://r" });
  });

  it("stops a process whose handshake fails", async () => {
    const adapter = fakeAdapter({
      initialize: () => {
        throw new Error("unsupported version");
      },
    });
    await expect(AcpConnection.start(fakeHost(adapter), { cwd: "/w" })).rejects.toThrow("unsupported version");
    expect(adapter.process.killed).toBe(true);
  });

  it("explains a missing Cursor CLI, with how to install it", async () => {
    const host = { spawn: async () => Promise.reject(new Error("program not found")), resolveDirectory: async (path) => path };
    await expect(AcpConnection.start(host, { cwd: "/w" })).rejects.toThrow(
      /needs Cursor's CLI on this computer\. Install it in a terminal with curl https:\/\/cursor\.com\/install -fsS \| bash/,
    );
  });

  it("routes updates to their session and answers Cursor's requests", async () => {
    const adapter = fakeAdapter({ initialize: () => initialized });
    const connection = await AcpConnection.start(fakeHost(adapter), { cwd: "/w" });
    const updates = [];
    connection.onSession("s1", (update) => updates.push(update));
    adapter.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "x" } } });
    adapter.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s2", update: { sessionUpdate: "y" } } });
    adapter.emit({ jsonrpc: "2.0", id: 7, method: "session/request_permission", params: { options: [{ kind: "allow_once", optionId: "ok" }] } });
    adapter.emit({ jsonrpc: "2.0", id: 8, method: "cursor/ask_question", params: {} });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(updates).toEqual([{ sessionUpdate: "x" }]);
    expect(adapter.sent.find((m) => m.id === 7).result).toEqual({ outcome: { outcome: "selected", optionId: "ok" } });
    // Declined so Cursor falls back to a permission prompt, as it does when
    // a client lacks its extension.
    expect(adapter.sent.find((m) => m.id === 8).error).toMatchObject({ code: -32601, message: expect.stringContaining("-32601") });
  });

  it("fails pending requests when the process exits, and says so", async () => {
    const adapter = fakeAdapter({ initialize: () => initialized, "session/prompt": () => NO_REPLY });
    const connection = await AcpConnection.start(fakeHost(adapter), { cwd: "/w" });
    const closes = [];
    connection.onClose((reason, stopped) => closes.push({ reason, stopped }));
    const prompt = connection.request("session/prompt", {});
    connection.stderr = "fatal: out of memory\n";
    adapter.process.exit(1);
    await expect(prompt).rejects.toThrow(/stopped with exit code 1:\nfatal: out of memory/);
    expect(closes).toEqual([{ reason: expect.stringContaining("exit code 1"), stopped: false }]);
    await expect(connection.request("session/new", {})).rejects.toThrow(/stopped/);
  });

  it("reports its own stop as stopped", async () => {
    const adapter = fakeAdapter({ initialize: () => initialized });
    const connection = await AcpConnection.start(fakeHost(adapter), { cwd: "/w" });
    const closes = [];
    connection.onClose((reason, stopped) => closes.push(stopped));
    await connection.stop();
    expect(closes).toEqual([true]);
    expect(adapter.process.killed).toBe(true);
  });

  it("times out a request Cursor never answers", async () => {
    vi.useFakeTimers();
    try {
      const adapter = fakeAdapter({ initialize: () => initialized, "session/new": () => NO_REPLY });
      const starting = AcpConnection.start(fakeHost(adapter), { cwd: "/w" });
      await vi.advanceTimersByTimeAsync(1);
      const connection = await starting;
      const request = connection.request("session/new", {}, 1000);
      const settled = expect(request).rejects.toThrow(/did not answer session\/new in time/);
      await vi.advanceTimersByTimeAsync(1001);
      await settled;
    } finally {
      vi.useRealTimers();
    }
  });
});
