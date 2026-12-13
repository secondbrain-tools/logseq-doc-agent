const LOG_PREFIX = "[BlockResolver]";
import { getCurrentLogseqApi } from "../../infra/logseq";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uuidCache = new Map<string, string | null>();

/**
 * True when the value already is a block UUID.
 */
export function isBlockUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/**
 * Parses "block:843", "id:843", or a bare numeric string "843".
 * Returns `null` when the ID cannot be parsed.
 */
export function parseNumericId(sourceId: string): number | null {
  const prefixed = sourceId.match(/^(?:block|id):(\d+)$/);
  if (prefixed) {
    return parseInt(prefixed[1], 10);
  }

  const trimmed = sourceId.trim();
  if (/^\d+$/.test(trimmed)) {
    return parseInt(trimmed, 10);
  }
  return null;
}

/**
 * Cached UUID for a source id, or `undefined` on a cache miss.
 */
function cachedUuid(sourceId: string): string | null | undefined {
  if (!uuidCache.has(sourceId)) return undefined;

  const cached = uuidCache.get(sourceId)!;
  console.log(`${LOG_PREFIX} cache hit: "${sourceId}" => ${cached ?? "null"}`);
  return cached;
}

/**
 * Resolves an unparsed id via the Logseq API. Logs and returns `null` on failure.
 */
async function resolveUncachedUuid(sourceId: string): Promise<string | null> {
  const numericId = parseNumericId(sourceId);
  if (numericId === null) {
    console.warn(`${LOG_PREFIX} could not parse numeric ID from "${sourceId}"`);
    return null;
  }
  return fetchBlockUuid(sourceId, numericId);
}

async function fetchBlockUuid(sourceId: string, numericId: number): Promise<string | null> {
  try {
    const block = await getCurrentLogseqApi().getBlock(numericId);
    const uuid = block?.uuid ?? null;
    console.log(`${LOG_PREFIX} resolved "${sourceId}" (id=${numericId}) => uuid=${uuid}`);
    return uuid;
  } catch (e) {
    console.warn(`${LOG_PREFIX} API error resolving "${sourceId}":`, e);
    return null;
  }
}

/**
 * Resolves a Logseq source_id string (e.g. "block:843", "id:843", a bare
 * numeric string "843", or an existing UUID) to the block's UUID, which is
 * what the DOM `blockid` attribute contains.
 *
 * Results are cached for the lifetime of the session so repeated lookups
 * (e.g. evidence + suggestion for the same child block) don't hit the API again.
 *
 * Returns `null` when the ID cannot be parsed or the block is not found.
 */
export async function resolveSourceIdToUuid(
  sourceId: string | null | undefined,
): Promise<string | null> {
  if (!sourceId) return null;

  // Already a UUID
  if (isBlockUuid(sourceId)) {
    return sourceId;
  }

  const cached = cachedUuid(sourceId);
  if (cached !== undefined) return cached;

  const uuid = await resolveUncachedUuid(sourceId);
  uuidCache.set(sourceId, uuid);
  return uuid;
}
