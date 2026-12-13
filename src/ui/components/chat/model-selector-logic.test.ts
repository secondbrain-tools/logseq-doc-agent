import { describe, expect, it } from "vitest";
import type { ProviderGroup } from "./ModelSelector.svelte";
import { getSelectedModelName } from "./model-selector-logic";

const groups: ProviderGroup[] = [
  { providerId: "openai", providerName: "OpenAI", models: [{ id: "gpt-4", name: "GPT-4" }] },
  {
    providerId: "anthropic",
    providerName: "Anthropic",
    models: [
      { id: "claude", name: "Claude" },
      { id: "gpt-4", name: "Custom GPT-4" },
    ],
  },
];

describe("getSelectedModelName", () => {
  it("returns the name from the matching provider when providerId is known", () => {
    expect(getSelectedModelName("gpt-4", "openai", groups)).toBe("GPT-4");
  });

  it("ignores same-named ids in other providers when providerId is known", () => {
    expect(getSelectedModelName("gpt-4", "anthropic", groups)).toBe("Custom GPT-4");
  });

  it("returns the raw id when the known provider has no such model", () => {
    expect(getSelectedModelName("gpt-4", "unknown-provider", groups)).toBe("gpt-4");
  });

  it("searches all groups when providerId is empty", () => {
    expect(getSelectedModelName("claude", "", groups)).toBe("Claude");
    expect(getSelectedModelName("gpt-4", "", groups)).toBe("GPT-4");
  });

  it("returns the placeholder when nothing is selected", () => {
    expect(getSelectedModelName("", "", groups)).toBe("Select Model");
  });

  it("returns the placeholder for an unknown id only when id is empty", () => {
    expect(getSelectedModelName("missing", "", groups)).toBe("missing");
  });
});
