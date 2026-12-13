import "@logseq/libs";
import {
  PROVIDERS,
  OPENAI_COMPAT_ID_PREFIX,
  OPENAI_COMPAT_KEY_PREFIX,
  parseOpenAICompatProviders,
  type SettingSchemaDesc,
  type OpenAICompatProviderMeta,
} from "../domain/settings/index";

// ---- Settings schema row factories ----

const headingRow = (key: string, title: string): SettingSchemaDesc => ({
  key,
  type: "heading",
  title,
  description: "",
  default: null,
});

const booleanRow = (
  key: string,
  title: string,
  description: string,
  def: boolean,
): SettingSchemaDesc => ({
  key,
  type: "boolean",
  title,
  description,
  default: def,
});

const stringRow = (
  key: string,
  title: string,
  description: string,
  def: string,
): SettingSchemaDesc => ({
  key,
  type: "string",
  title,
  description,
  default: def,
});

const passwordRow = (
  key: string,
  title: string,
  description: string,
): SettingSchemaDesc => ({
  key,
  type: "string",
  title,
  description,
  default: "",
  inputAs: "password",
});

const enumRow = (
  key: string,
  title: string,
  description: string,
  def: unknown,
  enumChoices: string[],
): SettingSchemaDesc => ({
  key,
  type: "enum",
  title,
  description,
  default: def,
  enumChoices,
});

// ---- Shared parsing / lookup helpers ----

const parseCustomModels = (rawValue: unknown): Record<string, string[]> => {
  let customModels: Record<string, string[]> = {};
  try {
    customModels = JSON.parse((rawValue as string) || "{}");
  } catch (e) {
    console.error("Failed to parse custom_models", e);
  }
  return customModels;
};

const resolveSetting = (current: Record<string, unknown>, key: string, fallback: unknown) =>
  current[key] !== undefined ? current[key] : fallback;

const trimmedString = (value: unknown): string => ((value as string) || "").trim();

const pickDefaultMiniModel = (choices: string[]): string =>
  choices.find((m) => m.includes("mini") || m.includes("flash") || m.includes("haiku")) || choices[0];

/**
 * Derives a short ID from a display label and guarantees uniqueness against
 * the existing list of compatible providers.
 *
 * Steps:
 *   1. Lowercase and replace every run of non-alphanumeric characters with `_`.
 *   2. Strip leading/trailing underscores.
 *   3. If the resulting base ID is already taken, append `_2`, `_3`, … until unique.
 */
function generateUniqueCompatProviderId(
  label: string,
  existing: OpenAICompatProviderMeta[],
): string {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "provider";

  const existingIds = new Set(existing.map((p) => p.id));

  if (!existingIds.has(base)) return base;

  let counter = 2;
  while (existingIds.has(`${base}_${counter}`)) counter++;
  return `${base}_${counter}`;
}

// ---- Settings schema construction ----

type EnabledModelOption = { label: string; value: string };

type SchemaBuildContext = {
  current: Record<string, unknown>;
  customModels: Record<string, string[]>;
  enabledModels: EnabledModelOption[];
};

/** Per-model rows shared by built-in and compatible providers' custom models. */
const appendCustomModelRows = (
  settings: SettingSchemaDesc[],
  idScope: string,
  modelName: string,
  removeDescription: string,
  reasoningDescription: string,
) => {
  settings.push(
    booleanRow(`remove_custom_model_${idScope}_${modelName}`, `Remove ${modelName}`, removeDescription, false),
  );
  settings.push(
    booleanRow(`disable_streaming_${idScope}_${modelName}`, `    ↳ Disable Streaming`, "Show full response at once.", false),
  );
  settings.push(
    booleanRow(`enable_reasoning_${idScope}_${modelName}`, `    ↳ Enable Reasoning`, reasoningDescription, false),
  );
};

const appendBuiltinModelRows = (
  settings: SettingSchemaDesc[],
  provider: (typeof PROVIDERS)[number],
  ctx: SchemaBuildContext,
) => {
  for (const model of provider.models) {
    const modelEnableKey = `enable_model_${model.value}`;
    settings.push(
      booleanRow(modelEnableKey, `Show ${model.label}`, "Include in model list.", model.defaultEnabled),
    );

    if (resolveSetting(ctx.current, modelEnableKey, model.defaultEnabled)) {
      ctx.enabledModels.push({ label: `${provider.label}: ${model.label}`, value: model.value });
      settings.push(
        booleanRow(`disable_streaming_${provider.id}_${model.value}`, `    ↳ Disable Streaming`, "Show full response at once instead of typing effect.", false),
      );
      settings.push(
        booleanRow(`enable_reasoning_${provider.id}_${model.value}`, `    ↳ Enable Reasoning`, "Enable reasoning capabilities for this model.", model.supportsReasoning || false),
      );
    }
  }
};

const appendProviderCustomModelRows = (
  settings: SettingSchemaDesc[],
  provider: (typeof PROVIDERS)[number],
  ctx: SchemaBuildContext,
) => {
  const providerCustomModels = ctx.customModels[provider.id] || [];
  if (providerCustomModels.length === 0) return;

  settings.push(headingRow(`heading_custom_models_${provider.id}`, `  Custom ${provider.label} Models`));
  for (const modelName of providerCustomModels) {
    ctx.enabledModels.push({ label: `${provider.label}: ${modelName} (Custom)`, value: modelName });
    appendCustomModelRows(
      settings,
      provider.id,
      modelName,
      "Remove this custom model.",
      "Enable reasoning capabilities for this custom model.",
    );
  }
};

const appendEnabledProviderRows = (
  settings: SettingSchemaDesc[],
  provider: (typeof PROVIDERS)[number],
  ctx: SchemaBuildContext,
) => {
  settings.push(passwordRow(provider.apiKeySettingKey, provider.apiKeyLabel, provider.apiKeyDesc));
  settings.push(headingRow(`heading_models_${provider.id}`, `  ${provider.label} Models`));

  appendBuiltinModelRows(settings, provider, ctx);
  appendProviderCustomModelRows(settings, provider, ctx);

  settings.push(
    stringRow(`add_custom_model_${provider.id}`, `Add New ${provider.label} Model`, "Enter model name and click away to add (e.g. gpt-4-32k)", ""),
  );
};

const appendBuiltinProviderRows = (settings: SettingSchemaDesc[], ctx: SchemaBuildContext) => {
  for (const provider of PROVIDERS) {
    const enableKey = `enable_provider_${provider.id}`;
    const defaultEnabled = provider.id === "openai";

    settings.push(headingRow(`spacer_provider_${provider.id}`, ""));
    settings.push(headingRow(`heading_provider_${provider.id}`, provider.label));
    settings.push(
      booleanRow(enableKey, `Enable ${provider.label}`, `Enable to configure ${provider.label} settings.`, defaultEnabled),
    );

    if (resolveSetting(ctx.current, enableKey, defaultEnabled)) {
      appendEnabledProviderRows(settings, provider, ctx);
    }
  }
};

// ---- OpenAI Compatible Providers (dynamic, multi-instance) ----

const appendCompatProviderRowsFor = (
  settings: SettingSchemaDesc[],
  compat: OpenAICompatProviderMeta,
  ctx: SchemaBuildContext,
) => {
  const providerId = `${OPENAI_COMPAT_ID_PREFIX}${compat.id}`;
  const keyPrefix = `${OPENAI_COMPAT_KEY_PREFIX}${compat.id}_`;

  settings.push(headingRow(`spacer_compat_${compat.id}`, ""));
  settings.push(headingRow(`heading_compat_${compat.id}`, `  ${compat.label}`));
  settings.push(
    booleanRow(`remove_compat_provider_${compat.id}`, `Remove ${compat.label}`, "Toggle on to remove this compatible provider.", false),
  );
  settings.push(passwordRow(`${keyPrefix}apiKey`, `${compat.label} API Key`, `API key for ${compat.label}.`));
  settings.push(
    stringRow(`${keyPrefix}name`, `${compat.label} Provider Name`, 'Internal name passed to the AI SDK (e.g. "openrouter"). Defaults to the short ID.', compat.id),
  );
  settings.push(
    stringRow(`${keyPrefix}baseURL`, `${compat.label} Base URL`, "API base URL (e.g. https://openrouter.ai/api/v1).", ""),
  );
  settings.push(
    booleanRow(`${keyPrefix}includeUsage`, `${compat.label} Include Usage in Streaming`, "Include token usage information in streaming responses.", false),
  );
  settings.push(headingRow(`heading_compat_models_${compat.id}`, `  ${compat.label} Models`));

  for (const modelName of ctx.customModels[providerId] || []) {
    ctx.enabledModels.push({ label: `${compat.label}: ${modelName}`, value: modelName });
    appendCustomModelRows(
      settings,
      providerId,
      modelName,
      "Remove this model.",
      "Enable reasoning capabilities for this model.",
    );
  }

  settings.push(
    stringRow(`add_custom_model_${providerId}`, `Add New ${compat.label} Model`, "Enter a model ID and click away to add (e.g. llama-3.1-70b-versatile).", ""),
  );
};

const appendCompatProviderRows = (settings: SettingSchemaDesc[], ctx: SchemaBuildContext) => {
  const compatProviders = parseOpenAICompatProviders(ctx.current);

  settings.push(headingRow("spacer_compat_providers", ""));
  settings.push(headingRow("heading_compat_providers", "OpenAI Compatible Providers"));
  settings.push(
    stringRow("add_compat_provider_label", "Add Provider — Display Name", 'Name for the new provider (e.g. "OpenRouter"). A unique short ID is derived from this name automatically.', ""),
  );
  settings.push(
    booleanRow("add_compat_provider_confirm", "Add this provider (turn on to create)", "After filling in the Display Name above, toggle this on to create the provider.", false),
  );

  for (const compat of compatProviders) {
    appendCompatProviderRowsFor(settings, compat, ctx);
  }
};

// ---- Merge Settings ----

const appendMergeRows = (settings: SettingSchemaDesc[]) => {
  settings.push(headingRow("merge_settings_heading", "Merge Configuration"));
  settings.push({
    key: "mergeFilterPatterns",
    type: "string",
    title: "Merge Property Filters (Wildcards allowed)",
    description:
      "Properties matching these patterns will be hidden in the merge editor but preserved on save. One pattern per line.",
    default: "logseq-doc-agent.*",
    inputAs: "textarea",
  });
  settings.push(
    booleanRow("get_merged_content_default", "Use Merged Content by Default", "If enabled, the AI will see the content from the merge property (proposed changes) instead of the block body (original content).", true),
  );
  settings.push(
    booleanRow("get_merged_content_both", "Provide Both Original and Merged Content", "If enabled, the AI will receive both the original content and the merged/proposed content.", false),
  );
};

// ---- Active Model Selection ----

const prependModelSelectionRows = (settings: SettingSchemaDesc[], enabledModels: EnabledModelOption[]) => {
  const modelEnumChoices = enabledModels.map((m) => m.value);

  settings.unshift(
    headingRow("spacer_global_models", "To refresh lists, switch to another tab and back"),
  );

  if (modelEnumChoices.length > 0) {
    settings.unshift(
      enumRow("miniModel", "Mini AI Model", "Select a smaller/faster model for quick tasks (e.g., summary, extraction).", pickDefaultMiniModel(modelEnumChoices), modelEnumChoices),
    );
    settings.unshift(
      enumRow("model", "Default AI Model", "Select the primary AI model for complex tasks.", modelEnumChoices[0], modelEnumChoices),
    );
  } else {
    settings.unshift(
      enumRow("model", "Default AI Model", "No models enabled. Please enable a provider below.", null, ["No models enabled"]),
    );
  }
};

// ---- Evaluation / Reasoning / Agent / UI / Storage ----

const appendPreferenceRows = (settings: SettingSchemaDesc[]) => {
  // Evaluation Setting
  settings.push(headingRow("heading_evaluation", "Evaluation"));
  settings.push(
    enumRow("cognitiveForcing_suggestionAlternatives", "Suggestion Alternatives", "How many alternative fixes should be generated for medium and high impact issues?", "2", ["1", "2", "3"]),
  );
  settings.push(
    booleanRow("cognitiveForcing_preCommitmentPrompt", "Pre-Commitment Prompt", "For high-impact criteria, ask for your self-assessment before revealing the AI evaluation score.", false),
  );
  settings.push(
    booleanRow("cognitiveForcing_counterargument", "Counterarguments", "Force the AI to argue against its own identified issues with a ↯ Counterargument. This helps prevent blind trust in the AI's critique.", true),
  );

  // Reasoning Effort Settings
  settings.push(headingRow("heading_reasoning", "Reasoning Effort"));
  settings.push(
    enumRow("defaultReasoningEffort", "Default Reasoning Effort", "Default reasoning effort for the main model (if supported).", "medium", ["none", "low", "medium", "high"]),
  );
  settings.push(
    enumRow("miniModelReasoningEffort", "Mini Model Reasoning Effort", "Default reasoning effort for the mini model (if supported).", "none", ["none", "low", "medium", "high"]),
  );

  // 2.5 Agent Configuration
  settings.push(headingRow("heading_agent_config", "Agent Configuration"));
  settings.push({
    key: "maxAgentCycles",
    type: "number",
    title: "Max Agent Cycles",
    description:
      "Maximum number of autonomous cycles (tool calls -> output -> continue) the agent can perform per request. Default: 10",
    default: 25,
  });

  // 3. UI Settings
  settings.push(headingRow("heading_ui", "UI Settings"));
  settings.push(
    stringRow("maximizedChatWidth", "Maximized Chat Width", 'Width of the chat area when maximized (e.g. "900px", "60%", "40rem"). Default: 900px', "80rem"),
  );

  // 4. Storage Settings
  settings.push(headingRow("heading_storage", "Storage Settings"));
  settings.push(
    stringRow("storageRoot", "Storage Root Page", 'The root page name for storing plugin data (chatlogs, prompts, etc.). Default: "logseq-doc-agent"', "logseq-doc-agent"),
  );
};

const configureSettings = () => {
  const currentSettings: Record<string, unknown> = logseq.settings || {};
  const ctx: SchemaBuildContext = {
    current: currentSettings,
    customModels: parseCustomModels(currentSettings["custom_models"]),
    enabledModels: [],
  };
  const settings: SettingSchemaDesc[] = [];

  // 1. Providers Section
  appendBuiltinProviderRows(settings, ctx);

  // ---- OpenAI Compatible Providers (dynamic, multi-instance) ----
  appendCompatProviderRows(settings, ctx);

  // Merge Settings
  appendMergeRows(settings);

  // 2. Active Model Selection
  prependModelSelectionRows(settings, ctx.enabledModels);

  appendPreferenceRows(settings);

  // The lib's inputAs union lacks "password"; cast the domain-shaped schema at the lib boundary.
  logseq.useSettingsSchema(settings as unknown as Parameters<typeof logseq.useSettingsSchema>[0]);
};

// ---- Settings change handling ----

type SettingsChangeContext = {
  newSettings: Record<string, unknown>;
  oldSettings: Record<string, unknown>;
  customModels: Record<string, string[]>;
  compatProviders: OpenAICompatProviderMeta[];
  shouldReconfigure: boolean;
  shouldUpdateCustomModels: boolean;
  shouldUpdateCompatProviders: boolean;
};

const createChangeContext = (
  newSettings: Record<string, unknown>,
  oldSettings: Record<string, unknown>,
): SettingsChangeContext => ({
  newSettings,
  oldSettings,
  customModels: parseCustomModels(newSettings["custom_models"]),
  compatProviders: [],
  shouldReconfigure: newSettings["custom_models"] !== oldSettings["custom_models"],
  shouldUpdateCustomModels: false,
  shouldUpdateCompatProviders: false,
});

const syncBuiltinModelToggles = (
  ctx: SettingsChangeContext,
  provider: (typeof PROVIDERS)[number],
) => {
  for (const model of provider.models) {
    const modelKey = `enable_model_${model.value}`;
    if (ctx.newSettings[modelKey] !== ctx.oldSettings[modelKey]) {
      ctx.shouldReconfigure = true;
    }
  }
};

const handleAddedBuiltinModel = (
  ctx: SettingsChangeContext,
  provider: (typeof PROVIDERS)[number],
) => {
  const addKey = `add_custom_model_${provider.id}`;
  const name = trimmedString(ctx.newSettings[addKey]);
  if (!name) return;

  if (!ctx.customModels[provider.id]) {
    ctx.customModels[provider.id] = [];
  }
  if (!ctx.customModels[provider.id].includes(name)) {
    ctx.customModels[provider.id].push(name);
    ctx.shouldUpdateCustomModels = true;
  }

  logseq.updateSettings({ [addKey]: "" });
};

const collectRemovedModels = (
  newSettings: Record<string, unknown>,
  idScope: string,
  models: string[],
): string[] => {
  const removed: string[] = [];
  for (const modelName of models) {
    const removeKey = `remove_custom_model_${idScope}_${modelName}`;
    if (newSettings[removeKey] === true) {
      removed.push(modelName);
      logseq.updateSettings({ [removeKey]: false });
    }
  }
  return removed;
};

const removeBuiltinModels = (ctx: SettingsChangeContext, provider: (typeof PROVIDERS)[number]) => {
  const models = ctx.customModels[provider.id] || [];
  const removed = collectRemovedModels(ctx.newSettings, provider.id, models);

  if (removed.length > 0) {
    ctx.customModels[provider.id] = ctx.customModels[provider.id].filter((m) => !removed.includes(m));
    ctx.shouldUpdateCustomModels = true;
  }
};

const syncBuiltinProvider = (ctx: SettingsChangeContext, provider: (typeof PROVIDERS)[number]) => {
  const enableKey = `enable_provider_${provider.id}`;
  if (ctx.newSettings[enableKey] !== ctx.oldSettings[enableKey]) {
    ctx.shouldReconfigure = true;
  }

  syncBuiltinModelToggles(ctx, provider);
  handleAddedBuiltinModel(ctx, provider);
  removeBuiltinModels(ctx, provider);
};

const syncBuiltinProviderSettings = (ctx: SettingsChangeContext) => {
  for (const provider of PROVIDERS) {
    syncBuiltinProvider(ctx, provider);
  }
};

const addCompatModel = (ctx: SettingsChangeContext, providerId: string): boolean => {
  const addKey = `add_custom_model_${providerId}`;
  const newModelName = trimmedString(ctx.newSettings[addKey]);
  if (!newModelName) return false;

  if (!ctx.customModels[providerId]) {
    ctx.customModels[providerId] = [];
  }

  let added = false;
  if (!ctx.customModels[providerId].includes(newModelName)) {
    ctx.customModels[providerId].push(newModelName);
    added = true;
  }

  logseq.updateSettings({ [addKey]: "" });
  return added;
};

const syncCompatModelAddRemove = (ctx: SettingsChangeContext, providerId: string): boolean => {
  let updated = addCompatModel(ctx, providerId);

  const compatModels = ctx.customModels[providerId] || [];
  const removed = collectRemovedModels(ctx.newSettings, providerId, compatModels);
  if (removed.length > 0) {
    ctx.customModels[providerId] = ctx.customModels[providerId].filter((m) => !removed.includes(m));
    updated = true;
  }
  return updated;
};

const syncCompatProviderModels = (ctx: SettingsChangeContext) => {
  for (const compat of ctx.compatProviders) {
    if (syncCompatModelAddRemove(ctx, `${OPENAI_COMPAT_ID_PREFIX}${compat.id}`)) {
      ctx.shouldUpdateCustomModels = true;
    }
  }
};

const addCompatProvider = (ctx: SettingsChangeContext) => {
  const newCompatLabel = trimmedString(ctx.newSettings["add_compat_provider_label"]);
  if (ctx.newSettings["add_compat_provider_confirm"] !== true) return;

  if (!newCompatLabel) {
    // Reset the toggle if fired without a label
    logseq.updateSettings({ add_compat_provider_confirm: false });
    return;
  }

  const newCompatId = generateUniqueCompatProviderId(newCompatLabel, ctx.compatProviders);
  ctx.compatProviders.push({ id: newCompatId, label: newCompatLabel });
  ctx.shouldUpdateCompatProviders = true;
  logseq.updateSettings({ add_compat_provider_label: "", add_compat_provider_confirm: false });
};

const removeCompatProviders = (ctx: SettingsChangeContext) => {
  const providersToRemove: string[] = [];
  for (const compat of ctx.compatProviders) {
    const removeKey = `remove_compat_provider_${compat.id}`;
    if (ctx.newSettings[removeKey] === true) {
      providersToRemove.push(compat.id);
      logseq.updateSettings({ [removeKey]: false });
    }
  }

  if (providersToRemove.length > 0) {
    ctx.compatProviders = ctx.compatProviders.filter((p) => !providersToRemove.includes(p.id));
    ctx.shouldUpdateCompatProviders = true;
  }
};

const syncCompatProviderList = (ctx: SettingsChangeContext) => {
  ctx.compatProviders = parseOpenAICompatProviders(ctx.newSettings);

  // Check for openai_compat_providers list change (triggers reconfigure)
  if (ctx.newSettings["openai_compat_providers"] !== ctx.oldSettings["openai_compat_providers"]) {
    ctx.shouldReconfigure = true;
  }

  addCompatProvider(ctx);
  removeCompatProviders(ctx);
};

const persistCustomModelsIfChanged = (ctx: SettingsChangeContext): boolean => {
  if (!ctx.shouldUpdateCustomModels) return false;
  logseq.updateSettings({ custom_models: JSON.stringify(ctx.customModels) });
  return true;
};

const persistCompatProvidersIfChanged = (ctx: SettingsChangeContext): boolean => {
  if (!ctx.shouldUpdateCompatProviders) return false;
  logseq.updateSettings({ openai_compat_providers: JSON.stringify(ctx.compatProviders) });
  return true;
};

const refreshSchemaIfNeeded = (ctx: SettingsChangeContext) => {
  if (ctx.shouldReconfigure) {
    console.log("Settings schema affecting configuration changed, refreshing schema...");
    configureSettings();
  }
};

const handleSettingsChanged = (
  newSettings: Record<string, unknown>,
  oldSettings: Record<string, unknown>,
) => {
  const ctx = createChangeContext(newSettings, oldSettings);

  // Check for provider enable/disable changes and apply custom model edits
  syncBuiltinProviderSettings(ctx);

  if (persistCustomModelsIfChanged(ctx)) return;

  // ---- Handle OpenAI Compatible providers ----
  syncCompatProviderList(ctx);

  if (persistCompatProvidersIfChanged(ctx)) return;

  // Add/remove custom models for each compatible provider
  syncCompatProviderModels(ctx);

  if (persistCustomModelsIfChanged(ctx)) return;

  refreshSchemaIfNeeded(ctx);
};

export const setupSettings = () => {
  // Initial configuration
  configureSettings();

  // Re-configure when settings change
  logseq.onSettingsChanged(handleSettingsChanged);
};
