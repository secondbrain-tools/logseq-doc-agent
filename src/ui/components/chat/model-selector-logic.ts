import type { ProviderGroup } from "./ModelSelector.svelte";

/**
 * Display name for the currently selected model.
 * When a provider id is known, only that provider's groups are searched;
 * otherwise all groups are. Falls back to the raw id, or a neutral
 * placeholder when nothing is selected.
 */
export function getSelectedModelName(val: string, pid: string, grps: ProviderGroup[]): string {
  const pool = pid ? grps.filter((g) => g.providerId === pid) : grps;
  for (const g of pool) {
    const found = g.models.find((m) => m.id === val);
    if (found) return found.name;
  }
  return val || "Select Model";
}
