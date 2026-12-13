import { describe, expect, it } from "vitest";

import type { Message } from "../../../domain/chat/types";
import {
  buildModelGroups,
  copyShortcutSelection,
  isCopyShortcut,
  isMaximizeShortcut,
  isTextEntryTarget,
  mergeToolMessages,
  resolveModelSelection,
  type ChatSettings,
} from "./chat-interface.utils";

function keyEvent(init: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    key: "x",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...init,
  });
}

function msg(partial: Partial<Message> & { id: string }): Message {
  return { role: "assistant", content: "", ...partial };
}

describe("mergeToolMessages", () => {
  it("returns empty list for empty input", () => {
    expect(mergeToolMessages([])).toEqual([]);
  });

  it("merges tool results and follow-up text into the assistant tool-call message", () => {
    const toolCallMsg = msg({
      id: "a1",
      parts: [{ type: "tool_call", toolCallId: "t1", toolName: "search" }],
    });
    const toolResultMsg = msg({
      id: "t1",
      role: "tool",
      parts: [{ type: "tool_result", toolCallId: "t1", text: "result" }],
    });
    const followUp = msg({ id: "a2", content: "Here is the answer" });

    const merged = mergeToolMessages([toolCallMsg, toolResultMsg, followUp]);

    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe("a1");
    expect(merged[0].content).toBe("Here is the answer");
    expect(merged[0].parts?.map((p) => p.type)).toEqual(["tool_call", "tool_result", "content"]);
    expect(merged[0].parts?.[2].text).toBe("Here is the answer");
  });

  it("merges consecutive assistant tool calls and does not mutate the input", () => {
    const first = msg({
      id: "a1",
      parts: [{ type: "tool_call", toolCallId: "t1", toolName: "search" }],
    });
    const second = msg({
      id: "a2",
      parts: [{ type: "tool_call", toolCallId: "t2", toolName: "open" }],
    });

    const merged = mergeToolMessages([first, second]);

    expect(merged).toHaveLength(1);
    expect(merged[0].parts?.map((p) => p.toolCallId)).toEqual(["t1", "t2"]);
    // Input must stay untouched (parts are copied, never shared).
    expect(first.parts).toHaveLength(1);
    expect(second.parts).toHaveLength(1);
  });

  it("keeps user messages and plain assistant text separate", () => {
    const user = msg({ id: "u1", role: "user", content: "hi" });
    const assistant = msg({ id: "a1", content: "hello" });

    const merged = mergeToolMessages([user, assistant]);

    expect(merged.map((m) => m.id)).toEqual(["u1", "a1"]);
  });
});

describe("buildModelGroups", () => {
  it("only includes the openai provider by default, with default-enabled models", () => {
    const groups = buildModelGroups({});

    expect(groups.map((g) => g.providerId)).toEqual(["openai"]);
    expect(groups[0].models.map((m) => m.id)).toEqual([
      "gpt-5.2",
      "gpt-5.1",
      "gpt-5-mini",
      "gpt-5-nano",
    ]);
    expect(groups[0].models.find((m) => m.id === "gpt-5.2")?.supportsReasoning).toBe(true);
    expect(groups[0].models.find((m) => m.id === "gpt-5-mini")?.supportsReasoning).toBe(false);
  });

  it("respects provider and model enable settings", () => {
    const groups = buildModelGroups({
      enable_provider_anthropic: true,
      "enable_model_claude-3-5-sonnet-20240620": false,
    });

    const anthropic = groups.find((g) => g.providerId === "anthropic");
    expect(anthropic?.models.map((m) => m.id)).toEqual(["claude-3-opus-20240229"]);
  });

  it("appends per-provider custom models with reasoning overrides", () => {
    const groups = buildModelGroups({
      custom_models: JSON.stringify({ openai: ["my-model"] }),
      "enable_reasoning_openai_my-model": true,
    });

    const openai = groups.find((g) => g.providerId === "openai");
    const custom = openai?.models.find((m) => m.id === "my-model");
    expect(custom).toEqual({ id: "my-model", name: "my-model (Custom)", supportsReasoning: true });
  });

  it("builds groups for openai-compatible providers", () => {
    const groups = buildModelGroups({
      openai_compat_providers: JSON.stringify([{ id: "openrouter", label: "OpenRouter" }]),
      custom_models: JSON.stringify({ openai_compat_openrouter: ["or-model"] }),
    });

    const compat = groups.find((g) => g.providerId === "openai_compat_openrouter");
    expect(compat?.providerName).toBe("OpenRouter");
    expect(compat?.models).toEqual([
      { id: "or-model", name: "or-model", supportsReasoning: false },
    ]);
  });

  it("ignores invalid custom_models JSON", () => {
    const groups = buildModelGroups({ custom_models: "not json" });
    expect(groups.map((g) => g.providerId)).toEqual(["openai"]);
  });
});

describe("resolveModelSelection", () => {
  const groups = [
    { providerId: "p1", providerName: "P1", models: [{ id: "a", name: "A" }] },
    { providerId: "p2", providerName: "P2", models: [{ id: "b", name: "B" }] },
  ];

  it("returns null when there are no groups", () => {
    expect(resolveModelSelection([], {}, false, "a")).toBeNull();
  });

  it("keeps a valid manual selection", () => {
    expect(resolveModelSelection(groups, {}, true, "a")).toBeNull();
  });

  it("switches to the configured default model", () => {
    expect(resolveModelSelection(groups, { model: "b" }, false, "a")).toEqual({
      model: "b",
      providerId: "p2",
    });
  });

  it("falls back to the first model when the current selection is invalid", () => {
    expect(resolveModelSelection(groups, {}, false, "gone")).toEqual({
      model: "a",
      providerId: "p1",
    });
  });
});

describe("key decisions", () => {
  it("detects the maximize shortcut (plain m or alt+arrowup)", () => {
    expect(isMaximizeShortcut(keyEvent({ key: "m" }))).toBe(true);
    expect(isMaximizeShortcut(keyEvent({ key: "m", ctrlKey: true }))).toBe(false);
    expect(isMaximizeShortcut(keyEvent({ key: "ArrowUp", altKey: true }))).toBe(true);
    expect(isMaximizeShortcut(keyEvent({ key: "ArrowUp" }))).toBe(false);
  });

  it("detects the copy shortcut", () => {
    expect(isCopyShortcut(keyEvent({ key: "c", ctrlKey: true }))).toBe(true);
    expect(isCopyShortcut(keyEvent({ key: "c", metaKey: true }))).toBe(true);
    expect(isCopyShortcut(keyEvent({ key: "c" }))).toBe(false);
  });

  it("detects text entry targets", () => {
    const textarea = keyEvent();
    Object.defineProperty(textarea, "target", { value: document.createElement("textarea") });
    expect(isTextEntryTarget(textarea)).toBe(true);

    const body = keyEvent();
    Object.defineProperty(body, "target", { value: document.body });
    expect(isTextEntryTarget(body)).toBe(false);
  });

  it("only intercepts the copy shortcut when text is selected inside the container", () => {
    const div = document.createElement("div");
    document.body.appendChild(div);

    expect(copyShortcutSelection(keyEvent({ key: "c" }), div)).toBeNull();
    expect(copyShortcutSelection(keyEvent({ key: "c", ctrlKey: true }), undefined)).toBeNull();
    // No selection in jsdom -> nothing to intercept.
    expect(copyShortcutSelection(keyEvent({ key: "c", ctrlKey: true }), div)).toBeNull();

    div.remove();
  });
});

describe("enabledSetting fallbacks via buildModelGroups settings shape", () => {
  it("treats non-boolean defined values by truthiness", () => {
    const settings: ChatSettings = { enable_provider_anthropic: 1 };
    expect(buildModelGroups(settings).map((g) => g.providerId)).toContain("anthropic");
  });
});
