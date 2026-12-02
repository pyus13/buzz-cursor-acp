import { describe, expect, it } from "vitest";
import {
  adopt,
  carry,
  DEFAULTS,
  describeMigration,
  readConfig,
  sameSession,
  sessionShape,
  SYNCED_SCHEMA,
  withSyncedSettings,
} from "../src/config.js";

describe("readConfig", () => {
  it("fills every field from the defaults", () => {
    expect(readConfig(undefined)).toEqual(DEFAULTS);
    expect(readConfig("nonsense")).toEqual(DEFAULTS);
  });

  it("keeps valid values and replaces invalid ones", () => {
    expect(
      readConfig({ model: " gpt-5.5 ", effort: "low", mode: "auto", workspace: "  ", scope: "channel", instructions: "x", context: "max", fast: "on" }),
    ).toEqual({ model: "gpt-5.5", effort: "low", mode: "auto", instructions: "x", workspace: "~/.buzz", scope: "channel", context: "max", fast: "on" });
    expect(readConfig({ mode: "yolo", scope: "everything", model: 3, context: "2m", fast: "yes" })).toMatchObject({
      mode: "bypassPermissions",
      scope: "thread",
      model: "",
      context: "",
      fast: "",
    });
  });
});

describe("synced settings", () => {
  it("lists only the settings that may sync", () => {
    expect(Object.keys(SYNCED_SCHEMA)).toEqual(["model", "effort", "scope", "mode", "context", "fast"]);
    expect(SYNCED_SCHEMA.mode).toContain("bypassPermissions");
  });

  it("takes synced values and keeps this device's for the rest", () => {
    const local = { ...DEFAULTS, effort: "high", workspace: "~/w", instructions: "local" };
    expect(withSyncedSettings(local, {})).toEqual(local);
    expect(withSyncedSettings(local, { model: "auto", effort: "", workspace: "/elsewhere" })).toEqual({
      ...local,
      model: "auto",
      effort: "",
    });
  });
});

describe("sessionShape", () => {
  it("is another session only with another workspace or scope, as in Buzz's Claude", () => {
    const base = readConfig({});
    const same = (change) => sameSession(sessionShape(base), sessionShape({ ...base, ...change }));
    expect(same({ model: "auto", mode: "plan", context: "max" })).toBe(true);
    expect(same({ instructions: "new" })).toBe(true);
    expect(same({ workspace: "~/w" })).toBe(false);
    expect(same({ scope: "channel" })).toBe(false);
  });
});

describe("changing harness", () => {
  it("carries instructions and a chosen workspace, and adopts them", () => {
    expect(carry({})).toEqual({});
    const carried = carry({ instructions: "Review PRs", workspace: "~/code" });
    expect(carried).toEqual({ instructions: "Review PRs", workspace: "~/code" });
    expect(adopt(carried, { ...DEFAULTS })).toEqual({ ...DEFAULTS, instructions: "Review PRs", workspace: "~/code" });
    expect(carry(adopt(carried, { ...DEFAULTS }))).toEqual(carried);
  });

  it("describes migrations with Buzz's own ids", () => {
    expect(describeMigration({ model: "auto", scope: "channel" })).toEqual([
      { id: "model", label: "Model", isOverride: true },
      { id: "thinking", label: "Thinking", isOverride: false },
      { id: "sessions", label: "Sessions", isOverride: true, unchangedKey: "channel" },
      { id: "permissions", label: "Permissions", isOverride: false },
    ]);
  });
});
