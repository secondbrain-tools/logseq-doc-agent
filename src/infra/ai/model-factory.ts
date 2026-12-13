import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createMistral } from "@ai-sdk/mistral";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { wrapLanguageModel, extractReasoningMiddleware, type LanguageModel } from "ai";
import { OPENAI_COMPAT_ID_PREFIX, OPENAI_COMPAT_KEY_PREFIX } from "../../domain/settings/index";

interface ModelConfig {
  model: LanguageModel;
  options: any;
}

/** Minimal typed view of the Logseq global settings object. */
interface LogseqGlobal {
  settings?: Record<string, unknown>;
}

// Access logseq settings from window object safely
function logseqSettings(): Record<string, unknown> {
  const win = window as Window & LogseqGlobal;
  return win.logseq?.settings || {};
}

// Per-provider model constructors, dispatched by exact provider id.
// Looked up via Object.hasOwn so inherited Object.prototype keys (e.g. "toString")
// are never mistaken for a supported provider.
const PROVIDER_MODEL_FACTORIES: Record<
  string,
  (modelId: string, apiKey: string) => LanguageModel
> = {
  openai: (modelId, apiKey) => createOpenAI({ apiKey })(modelId),
  anthropic: (modelId, apiKey) => createAnthropic({ apiKey })(modelId),
  google: (modelId, apiKey) => createGoogle({ apiKey })(modelId),
  mistral: (modelId, apiKey) =>
    // Raw model, middleware applied in configureModel if needed
    createMistral({ apiKey })(modelId),
};

// For dynamic OpenAI-compatible providers the key is oc_<userID>_apiKey;
// for all others it follows the <providerId>ApiKey convention.
function apiKeySettingsKey(providerId: string): string {
  return providerId.startsWith(OPENAI_COMPAT_ID_PREFIX)
    ? `${OPENAI_COMPAT_KEY_PREFIX}${providerId.slice(OPENAI_COMPAT_ID_PREFIX.length)}_apiKey`
    : `${providerId}ApiKey`;
}

function requireApiKey(settings: Record<string, unknown>, providerId: string): string {
  const value = settings[apiKeySettingsKey(providerId)];
  if (typeof value !== "string" || !value) {
    throw new Error(`API key for provider ${providerId} not found in settings.`);
  }
  return value;
}

// Dynamic OpenAI-compatible provider: providerId = "openai_compat_<userID>"
function createOpenAICompatibleModel(
  modelId: string,
  providerId: string,
  apiKey: string,
  settings: Record<string, unknown>,
): LanguageModel {
  const userProviderId = providerId.slice(OPENAI_COMPAT_ID_PREFIX.length);
  const keyPrefix = `${OPENAI_COMPAT_KEY_PREFIX}${userProviderId}_`;

  const nameSetting = settings[`${keyPrefix}name`];
  const name =
    typeof nameSetting === "string" && nameSetting.length > 0 ? nameSetting : userProviderId;
  const baseURLSetting = settings[`${keyPrefix}baseURL`];
  const baseURL = typeof baseURLSetting === "string" ? baseURLSetting : "";
  const includeUsage = settings[`${keyPrefix}includeUsage`] === true;

  if (!baseURL) {
    throw new Error(
      `Base URL for OpenAI-compatible provider "${userProviderId}" is not configured in settings.`,
    );
  }

  const compatibleProvider = createOpenAICompatible({
    name,
    apiKey,
    baseURL,
    includeUsage,
  });
  return compatibleProvider(modelId);
}

export class ModelFactory {
  public getModel(modelId: string, providerId: string): LanguageModel {
    return this.createModel(modelId, providerId);
  }

  private createModel(modelId: string, providerId: string): LanguageModel {
    const settings = logseqSettings();
    const apiKey = requireApiKey(settings, providerId);

    const exactFactory = Object.hasOwn(PROVIDER_MODEL_FACTORIES, providerId)
      ? PROVIDER_MODEL_FACTORIES[providerId]
      : undefined;
    if (exactFactory) {
      return exactFactory(modelId, apiKey);
    }
    if (providerId.startsWith(OPENAI_COMPAT_ID_PREFIX)) {
      return createOpenAICompatibleModel(modelId, providerId, apiKey, settings);
    }
    throw new Error(`Provider ${providerId} not supported yet.`);
  }

  public isStreamingDisabled(modelId: string, providerId: string): boolean {
    return logseqSettings()[`disable_streaming_${providerId}_${modelId}`] === true;
  }

  public configureModel(
    modelId: string,
    providerId: string,
    reasoningEffort: "none" | "low" | "medium" | "high" | undefined,
  ): ModelConfig {
    let model = this.getModel(modelId, providerId);
    const options: any = {
      providerOptions: {},
    };

    if (!reasoningEffort || reasoningEffort === "none") {
      return { model, options: {} };
    }

    if (providerId === "openai") {
      options.providerOptions.openai = {
        reasoningEffort: reasoningEffort,
        reasoningSummary: "auto",
      };
    } else if (providerId === "anthropic") {
      options.providerOptions.anthropic = {
        effort: reasoningEffort,
      };
    } else if (providerId === "google") {
      options.providerOptions.google = {
        thinkingConfig: {
          thinkingLevel: reasoningEffort,
          includeThoughts: true,
        },
      };
    } else if (providerId === "mistral") {
      // Mistral requires middleware for reasoning extraction
      model = wrapLanguageModel({
        model: model as any, // Cast to any to bypass strict type check for now, assuming compatible underlying model
        middleware: extractReasoningMiddleware({
          tagName: "think",
        }),
      });
    }

    return { model, options };
  }
}
