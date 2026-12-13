import { describe, expect, it } from "vitest";
import type { AgentDefinition } from "../../../domain/agent/types";
import { popoverStyleFor, selectorLabel, splitAgents } from "./agent-selector-logic";

function agent(overrides: Partial<AgentDefinition>): AgentDefinition {
  return {
    name: "a",
    enabled: true,
    isDefault: false,
    description: "",
    tools: [],
    ...overrides,
  } as AgentDefinition;
}

describe("splitAgents", () => {
  it("splits by enabled flag, preserving order", () => {
    const on = agent({ name: "on" });
    const off = agent({ name: "off", enabled: false });
    const result = splitAgents([on, off, agent({ name: "on2" })]);
    expect(result.enabled.map((a) => a.name)).toEqual(["on", "on2"]);
    expect(result.disabled.map((a) => a.name)).toEqual(["off"]);
  });

  it("returns empty lists for no agents", () => {
    expect(splitAgents([])).toEqual({ enabled: [], disabled: [] });
  });
});

describe("selectorLabel", () => {
  it("uses the selected agent name", () => {
    expect(selectorLabel(agent({ name: "Writer" }))).toBe("Writer");
  });

  it("falls back to the placeholder", () => {
    expect(selectorLabel(null)).toBe("Select Agent");
  });
});

describe("popoverStyleFor", () => {
  it("positions above the trigger with a 4px gap and min width", () => {
    const rect = { top: 100, left: 20, width: 150 } as DOMRect;
    const style = popoverStyleFor(rect);
    expect(style).toContain("top: 96px");
    expect(style).toContain("left: 20px");
    expect(style).toContain("width: 220px");
    expect(style).toContain("transform: translateY(-100%)");
  });

  it("keeps a trigger wider than the minimum", () => {
    const rect = { top: 0, left: 0, width: 300 } as DOMRect;
    expect(popoverStyleFor(rect)).toContain("width: 300px");
  });
});
