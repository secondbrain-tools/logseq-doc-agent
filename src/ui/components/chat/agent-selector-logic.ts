import type { AgentDefinition } from "../../../domain/agent/types";

type SplitAgents = {
  enabled: AgentDefinition[];
  disabled: AgentDefinition[];
}

/** Split agents into enabled (popover / "Active") and disabled (modal only). */
export function splitAgents(agents: AgentDefinition[]): SplitAgents {
  const enabled: AgentDefinition[] = [];
  const disabled: AgentDefinition[] = [];
  for (const agent of agents) {
    if (agent.enabled) {
      enabled.push(agent);
    } else {
      disabled.push(agent);
    }
  }
  return { enabled, disabled };
}

/** Trigger label: selected agent name, or the placeholder. */
export function selectorLabel(selected: AgentDefinition | null): string {
  return selected?.name || "Select Agent";
}

/** Fixed-position style for the popover anchored above the trigger rect. */
export function popoverStyleFor(rect: DOMRect): string {
  const gap = 4;
  const top = rect.top - gap;
  const left = rect.left;
  const width = Math.max(rect.width, 220); // Slightly wider for the header
  return `
            position: fixed;
            top: ${top}px;
            left: ${left}px;
            width: ${width}px;
            transform: translateY(-100%);
            z-index: 99999;
        `;
}
