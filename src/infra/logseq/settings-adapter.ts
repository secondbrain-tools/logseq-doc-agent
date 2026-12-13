import type { ISettingsPort } from "../../application/ports/settings-port";

/**
 * Adapter to access Logseq settings from the global window object
 */

/** Shape of the Logseq plugin host object injected on the window. */
interface WindowWithLogseq {
  logseq?: { settings?: Record<string, unknown> };
}

function readLogseqSettings(): Record<string, unknown> {
  // window.logseq is injected by the Logseq plugin host, not part of the DOM Window type.
  const logseq = (window as unknown as WindowWithLogseq).logseq;
  return logseq?.settings || {};
}

export class LogseqSettingsAdapter implements ISettingsPort {
  get<T = any>(key: string, defaultValue?: T): T {
    const value = readLogseqSettings()[key];

    if (value === undefined || value === null) {
      return defaultValue as T;
    }

    // Logseq settings are untyped JSON; the caller declares the expected shape via T.
    return value as T;
  }
}
