/**
 * Normalizes an unknown error thrown by the Vercel AI SDK (or any HTTP layer)
 * into a short, actionable message suitable for display in the chat UI.
 *
 * Handles:
 *   - AI SDK `AI_APICallError` shape (has `statusCode`, `url`, `message`)
 *   - Generic Error objects
 *   - Anything else (falls back to String())
 */
/** Maps an HTTP status code class to an actionable hint. First match wins. */
const STATUS_HINTS: ReadonlyArray<{ matches: (statusCode: number) => boolean; hint: string }> = [
  { matches: (c) => c === 401 || c === 403, hint: "Check that the API key is correct." },
  { matches: (c) => c === 404, hint: "Check the provider base URL and model ID." },
  { matches: (c) => c === 429, hint: "Rate limit reached — try again later." },
  {
    matches: (c) => c >= 500,
    hint: "The provider returned a server error — try again or check its status page.",
  },
];

const DEFAULT_HINT = "Check the provider settings.";

/** Resolves the hint for a status code, falling back to a generic one. */
function statusHint(statusCode: number): string {
  return STATUS_HINTS.find((entry) => entry.matches(statusCode))?.hint ?? DEFAULT_HINT;
}

/** Formats the request URL origin as "(origin)", or "" when absent/malformed. */
function urlOriginHint(url: string | undefined): string {
  if (!url) return "";
  try {
    return ` (${new URL(url).origin})`;
  } catch {
    // ignore malformed URLs
    return "";
  }
}

/** True when the raw message adds context beyond the status code itself. */
function hasDetailedMessage(rawMessage: string, statusCode: number): boolean {
  if (!rawMessage) return false;
  return (
    !rawMessage.toLowerCase().includes(`status ${statusCode}`) &&
    rawMessage !== String(statusCode) &&
    rawMessage.toLowerCase() !== "bad request"
  );
}

/** Composes the message for AI SDK API-call errors carrying a status code. */
function formatStatusError(statusCode: number, rawMessage: string, url: string | undefined): string {
  const urlHint = urlOriginHint(url);
  const hint = statusHint(statusCode);
  const details = hasDetailedMessage(rawMessage, statusCode) ? ` Details: ${rawMessage}` : "";
  return `Request failed with status ${statusCode}${urlHint}. ${hint}${details}`;
}

/** Extracts AI SDK `AI_APICallError`-style fields from an unknown error. */
function extractErrorFields(error: unknown): {
  statusCode: number | undefined;
  rawMessage: string;
  url: string | undefined;
} {
  const e = error as Record<string, unknown>;
  return {
    statusCode: typeof e.statusCode === "number" ? e.statusCode : undefined,
    rawMessage: typeof e.message === "string" ? e.message : String(error),
    url: typeof e.url === "string" ? e.url : undefined,
  };
}

export function normalizeAiErrorMessage(error: unknown): string {
  if (error == null) return "An unknown error occurred.";

  const { statusCode, rawMessage, url } = extractErrorFields(error);

  if (statusCode !== undefined) {
    return formatStatusError(statusCode, rawMessage, url);
  }

  return rawMessage || "An unknown error occurred.";
}
