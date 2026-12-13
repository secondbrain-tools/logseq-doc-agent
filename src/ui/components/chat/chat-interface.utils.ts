// Pure helpers for ChatInterface.svelte (model loading, message merging, key decisions).
import { PROVIDERS, OPENAI_COMPAT_ID_PREFIX, parseOpenAICompatProviders } from "../../../domain/settings/index";
import type { Message, MessagePart } from "../../../domain/chat/types";
import type { ModelItem, ProviderGroup } from "./ModelSelector.svelte";

/** Minimal shape of the Logseq settings store used by the chat UI. */
export type ChatSettings = Record<string, unknown>;

interface BuiltinModel {
  value: string;
  label: string;
  defaultEnabled: boolean;
  supportsReasoning?: boolean;
}

interface BuiltinProvider {
  id: string;
  label: string;
  models: BuiltinModel[];
}

interface SelectedModel {
  model: string;
  providerId: string;
}

interface ContextMenuOption {
  label: string;
  action: () => void;
}

// --- Settings flag resolution ---

/**
 * Resolve a boolean setting with the same semantics as
 * `settings[key] !== undefined ? settings[key] : fallback` in a boolean context:
 * booleans pass through, missing keys fall back, other values use truthiness.
 */
function enabledSetting(settings: ChatSettings, key: string, fallback: boolean): boolean {
  const value = settings[key];
  if (typeof value === "boolean") return value;
  return value === undefined ? fallback : Boolean(value);
}

function parseCustomModels(settings: ChatSettings): Record<string, string[]> {
  const raw = settings["custom_models"];
  try {
    return JSON.parse(typeof raw === "string" && raw ? raw : "{}");
  } catch (e) {
    console.error("Failed to parse custom_models", e);
    return {};
  }
}

// --- Model group loading ---

function reasoningKey(providerId: string, modelId: string): string {
  return `enable_reasoning_${providerId}_${modelId}`;
}

function builtinModelEntry(
  provider: BuiltinProvider,
  model: BuiltinModel,
  settings: ChatSettings,
): ModelItem {
  return {
    id: model.value,
    name: model.label,
    supportsReasoning: enabledSetting(
      settings,
      reasoningKey(provider.id, model.value),
      !!model.supportsReasoning,
    ),
  };
}

function customModelEntry(providerId: string, modelName: string, settings: ChatSettings): ModelItem {
  return {
    id: modelName,
    name: `${modelName} (Custom)`,
    supportsReasoning: enabledSetting(settings, reasoningKey(providerId, modelName), false),
  };
}

function compatModelEntry(providerId: string, modelName: string, settings: ChatSettings): ModelItem {
  return {
    id: modelName,
    name: modelName,
    supportsReasoning: enabledSetting(settings, reasoningKey(providerId, modelName), false),
  };
}

function providerGroupModels(
  provider: BuiltinProvider,
  settings: ChatSettings,
  customModels: Record<string, string[]>,
): ModelItem[] {
  const builtin = provider.models
    .filter((model) => enabledSetting(settings, `enable_model_${model.value}`, model.defaultEnabled))
    .map((model) => builtinModelEntry(provider, model, settings));
  const custom = (customModels[provider.id] || []).map((modelName) =>
    customModelEntry(provider.id, modelName, settings),
  );
  return [...builtin, ...custom];
}

function providerGroups(
  settings: ChatSettings,
  customModels: Record<string, string[]>,
): ProviderGroup[] {
  const groups: ProviderGroup[] = [];
  for (const provider of PROVIDERS) {
    if (!enabledSetting(settings, `enable_provider_${provider.id}`, provider.id === "openai"))
      continue;
    const models = providerGroupModels(provider, settings, customModels);
    if (models.length > 0) {
      groups.push({ providerId: provider.id, providerName: provider.label, models });
    }
  }
  return groups;
}

function compatProviderGroups(
  settings: ChatSettings,
  customModels: Record<string, string[]>,
): ProviderGroup[] {
  return parseOpenAICompatProviders(settings).flatMap((compat) => {
    const providerId = `${OPENAI_COMPAT_ID_PREFIX}${compat.id}`;
    const models = (customModels[providerId] || []).map((modelName) =>
      compatModelEntry(providerId, modelName, settings),
    );
    if (models.length === 0) return [];
    return [{ providerId, providerName: compat.label, models }];
  });
}

/** Merge built-in providers, per-provider custom models and OpenAI-compatible providers into model groups. */
export function buildModelGroups(settings: ChatSettings): ProviderGroup[] {
  const customModels = parseCustomModels(settings);
  return [...providerGroups(settings, customModels), ...compatProviderGroups(settings, customModels)];
}

// --- Selected model reconciliation ---

function isKnownModel(models: ModelItem[], id: string): boolean {
  return models.some((m) => m.id === id);
}

function defaultModelId(settings: ChatSettings, allModels: ModelItem[]): string | null {
  const setting = settings["model"];
  if (typeof setting === "string" && setting && isKnownModel(allModels, setting)) return setting;
  return null;
}

function providerForModel(groups: ProviderGroup[], modelId: string): string | undefined {
  const group = groups.find((g) => isKnownModel(g.models, modelId));
  return group?.providerId;
}

function preferredModel(
  settings: ChatSettings,
  allModels: ModelItem[],
  currentModel: string,
  currentIsValid: boolean,
): string {
  return defaultModelId(settings, allModels) ?? (currentIsValid ? currentModel : allModels[0].id);
}

/**
 * Decide the model/provider selection after groups reload.
 * Returns null when the current selection should be kept as-is.
 */
export function resolveModelSelection(
  groups: ProviderGroup[],
  settings: ChatSettings,
  userHasSelected: boolean,
  currentModel: string,
): SelectedModel | null {
  if (groups.length === 0) return null;
  const allModels = groups.flatMap((g) => g.models);
  const currentIsValid = isKnownModel(allModels, currentModel);
  if (userHasSelected && currentIsValid) return null;
  const model = preferredModel(settings, allModels, currentModel, currentIsValid);
  const providerId = providerForModel(groups, model);
  return providerId === undefined ? null : { model, providerId };
}

// --- Merging consecutive tool messages ---

function isToolMessage(msg: Message): boolean {
  return !!msg.parts && msg.parts.some((p) => p.type === "tool_call" || p.type === "tool_result");
}

function appendParts(target: Message, source: Message): void {
  target.parts = [...(target.parts || []), ...(source.parts || [])];
}

function isMergeableAssistantText(msg: Message): boolean {
  return !!msg.content && (!msg.parts || msg.parts.length === 0);
}

function appendAssistantText(target: Message, source: Message): void {
  const textPart: MessagePart = { type: "content", text: source.content };
  target.parts = [...(target.parts || []), textPart];
  target.content = target.content ? target.content + "\n" + source.content : source.content;
}

function mergeIntoToolTarget(current: Message, msg: Message): boolean {
  if (msg.role === "tool") {
    appendParts(current, msg);
    return true;
  }
  if (msg.role !== "assistant") return false;
  if (isToolMessage(msg)) {
    appendParts(current, msg);
    return true;
  }
  if (isMergeableAssistantText(msg)) {
    appendAssistantText(current, msg);
    return true;
  }
  return false;
}

function tryMergeToolMessage(current: Message, msg: Message): boolean {
  if (current.role !== "assistant" || !isToolMessage(current)) return false;
  return mergeIntoToolTarget(current, msg);
}

/**
 * Merge tool results and follow-up text into the assistant message that issued the tool calls.
 * Does not mutate the input messages (parts arrays are copied).
 */
export function mergeToolMessages(msgs: Message[]): Message[] {
  const result: Message[] = [];
  let current: Message | null = null;
  for (const msg of msgs) {
    if (current && tryMergeToolMessage(current, msg)) continue;
    if (current) result.push(current);
    current = { ...msg, parts: msg.parts ? [...msg.parts] : undefined };
  }
  if (current) result.push(current);
  return result;
}

// --- Key decisions ---

/** Plain "m" or Alt+ArrowUp toggles maximize on the highlighted bubble. */
export function isMaximizeShortcut(e: KeyboardEvent): boolean {
  if (e.key === "m") return !e.ctrlKey && !e.metaKey && !e.altKey;
  return e.key === "ArrowUp" && e.altKey;
}

export function isTextEntryTarget(e: KeyboardEvent): boolean {
  const tag = e.target instanceof HTMLElement ? e.target.tagName.toLowerCase() : "";
  return tag === "textarea" || tag === "input";
}

export function isCopyShortcut(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && e.key === "c";
}

function selectionWithinContainer(container: HTMLElement, selection: Selection | null): boolean {
  const anchor = selection?.anchorNode;
  return !!anchor && container.contains(anchor);
}

function selectionWithin(container: HTMLElement): string | null {
  const doc = container.ownerDocument ?? document;
  const selection = doc.getSelection();
  const text = selection?.toString() ?? "";
  if (!text) return null;
  return selectionWithinContainer(container, selection) ? text : null;
}

/** Text selected with Ctrl/Cmd+C inside `container`, or null when the shortcut must not be intercepted. */
export function copyShortcutSelection(
  e: KeyboardEvent,
  container: HTMLElement | undefined,
): string | null {
  if (!isCopyShortcut(e) || !container) return null;
  return selectionWithin(container);
}

export type { ContextMenuOption };
