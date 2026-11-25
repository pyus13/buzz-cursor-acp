import { describe, expect, it } from "vitest";
import {
  accountOf,
  buzzToolOf,
  nearestLevel,
  observationsOf,
  permissionAnswer,
  promptSections,
  steerPrompt,
  stepOf,
  streamFailureOf,
  thinkingOf,
  withSystemPrompt,
} from "../src/acp/protocol.js";

describe("prompts", () => {
  it("renames the event section of a steered message and adds the note", () => {
    const steered = steerPrompt("context\n<buzz-event>\nhello\n</buzz-event>");
    expect(steered).toContain("<new-message-arrived-while-you-were-working>\nhello\n</new-message-arrived-while-you-were-working>");
    expect(steered).toMatch(/A new message arrived while you were working/);
  });

  it("puts Buzz's system prompt before a new session's first prompt", () => {
    expect(withSystemPrompt("hi", "Be brief.\n")).toBe("<buzz-system-prompt>\nBe brief.\n</buzz-system-prompt>\n\nhi");
    expect(withSystemPrompt("hi", "")).toBe("hi");
  });
});

describe("stepOf", () => {
  it("names a tool by the update that names it, and what it acts on", () => {
    expect(stepOf({ sessionUpdate: "tool_call", kind: "execute", title: "Terminal", rawInput: {} })).toEqual({ tool: "Shell" });
    expect(stepOf({ sessionUpdate: "tool_call_update", kind: "execute", rawInput: { command: "npm test" } })).toEqual({ tool: "Shell", target: "npm test" });
    expect(stepOf({ sessionUpdate: "tool_call_update", kind: "read", rawInput: { path: "/a/b/c.ts" } })).toEqual({ tool: "Read", target: "c.ts" });
    expect(stepOf({ sessionUpdate: "tool_call_update", status: "completed" })).toBeUndefined();
    expect(stepOf({ sessionUpdate: "tool_call", kind: "other", title: "MCP: tool", rawInput: {} })).toBeUndefined();
    expect(stepOf({ sessionUpdate: "tool_call_update", kind: "execute", rawInput: { command: "x".repeat(200) } }).target).toHaveLength(80);
  });

  it("knows Buzz's tools by Cursor's MCP names", () => {
    expect(stepOf({ sessionUpdate: "tool_call_update", title: "buzz: send", rawInput: { providerIdentifier: "buzz", toolName: "send" } })).toEqual({ tool: "send" });
    expect(buzzToolOf({ title: "buzz-send: reply_in_subthread" })).toBe("reply_in_subthread");
    expect(buzzToolOf({ rawInput: { providerIdentifier: "github", toolName: "search" } })).toBeUndefined();
  });

  it("shows thinking and writing, and nothing else", () => {
    expect(stepOf({ sessionUpdate: "agent_thought_chunk" })).toEqual({ tool: "Thinking" });
    expect(stepOf({ sessionUpdate: "agent_message_chunk" })).toEqual({ tool: "Writing reply" });
    expect(stepOf({ sessionUpdate: "available_commands_update" })).toBeUndefined();
  });

  it("finds the error Cursor writes when its connection fails", () => {
    const chunk = (text) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    expect(streamFailureOf(chunk("\n\nError: RetriableError: WritableIterable is closed"))).toBe("RetriableError: WritableIterable is closed");
    expect(streamFailureOf(chunk("There was no error."))).toBeUndefined();
  });
});

describe("permissionAnswer", () => {
  const options = [
    { optionId: "allow-once", kind: "allow_once" },
    { optionId: "allow-always", kind: "allow_always" },
    { optionId: "reject-once", kind: "reject_once" },
  ];
  const selected = (optionId) => ({ outcome: { outcome: "selected", optionId } });
  const ask = (toolCall, mode) => permissionAnswer({ options, toolCall }, mode);

  it("allows once, so no lasting rule is written to Cursor's settings", () => {
    expect(ask({ kind: "execute" }, "bypassPermissions")).toEqual(selected("allow-once"));
    expect(permissionAnswer({ options: [{ optionId: "always", kind: "allow_always" }] }, "auto")).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("in Plan, declines what would change something, but not reading or Buzz's tools", () => {
    expect(ask({ kind: "execute" }, "plan")).toEqual(selected("reject-once"));
    expect(ask({ kind: "edit" }, "plan")).toEqual(selected("reject-once"));
    expect(ask({ kind: "read" }, "plan")).toEqual(selected("allow-once"));
    expect(ask({ kind: "other", title: "buzz-send: send" }, "plan")).toEqual(selected("allow-once"));
  });
});

describe("thinking", () => {
  const option = (id, values, current) => ({ id, category: "thought_level", currentValue: current, options: values.map((value) => ({ value })) });

  it("makes one scale of a model's effort and on/off switch", () => {
    const both = thinkingOf([option("thinking", ["false", "true"], "true"), option("effort", ["low", "high"], "high"), { id: "fast", category: "model_config" }]);
    expect(both.levels).toEqual([
      { id: "off", set: { thinking: "false" } },
      { id: "low", set: { thinking: "true", effort: "low" } },
      { id: "high", set: { thinking: "true", effort: "high" } },
    ]);
    expect(both.current).toBe("high");
    expect(thinkingOf([option("thinking", ["false", "true"], "false")])).toEqual({
      levels: [
        { id: "off", set: { thinking: "false" } },
        { id: "on", set: { thinking: "true" } },
      ],
      current: "off",
    });
    expect(thinkingOf([option("reasoning", ["medium", "extra-high"], "extra-high")]).current).toBe("xhigh");
    expect(thinkingOf([])).toEqual({ levels: [], current: undefined });
  });

  it("moves a level to the nearest one a model has", () => {
    const levels = (...ids) => ids.map((id) => ({ id }));
    expect(nearestLevel(levels("low", "medium", "high"), "max").id).toBe("high");
    expect(nearestLevel(levels("none", "low", "medium"), "off").id).toBe("none");
    expect(nearestLevel(levels("off", "on"), "xhigh").id).toBe("on");
    expect(nearestLevel(levels("low", "high"), "medium").id).toBe("low");
    expect(nearestLevel([], "high")).toBeUndefined();
  });
});

describe("usage and account", () => {
  it("records a turn as one model request, with its tokens unknown", () => {
    expect(observationsOf({ stopReason: "end_turn" }, "gpt-5.5", 5)).toEqual([{ at: 5, model: "gpt-5.5", tokens: {} }]);
    expect(observationsOf(undefined, "gpt-5.5")).toEqual([]);
  });

  it("reads who cursor-agent status says is signed in", () => {
    expect(accountOf("\u001b[32m✓\u001b[0m Logged in as a@b.com\nTeam: Acme (id 12)\n")).toEqual({ signedIn: true, email: "a@b.com", team: "Acme" });
    expect(accountOf("Not logged in")).toEqual({ signedIn: false });
    expect(accountOf(null)).toBeUndefined();
  });
});

describe("promptSections", () => {
  it("splits top-level framing, keeping loose text as its own section", () => {
    expect(promptSections("intro\n<buzz-event>\nhello\n</buzz-event>")).toEqual([
      { tag: "buzz-event", body: "hello" },
      { tag: "text", body: "intro" },
    ]);
  });
});
