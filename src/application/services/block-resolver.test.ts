import { beforeEach, describe, expect, it, vi } from "vitest";

const getBlock = vi.fn();

vi.mock("../../infra/logseq", () => ({
  getCurrentLogseqApi: () => ({ getBlock }),
}));

import { isBlockUuid, parseNumericId, resolveSourceIdToUuid } from "./block-resolver";

const UUID = "0123abcd-90ab-12de-89ef-0123456789ab";

describe("isBlockUuid", () => {
  it("accepts UUIDs and rejects other id forms", () => {
    expect(isBlockUuid(UUID)).toBe(true);
    expect(isBlockUuid("block:843")).toBe(false);
    expect(isBlockUuid("843")).toBe(false);
  });
});

describe("parseNumericId", () => {
  it("parses prefixed and bare numeric ids", () => {
    expect(parseNumericId("block:843")).toBe(843);
    expect(parseNumericId("id:42")).toBe(42);
    expect(parseNumericId(" 843 ")).toBe(843);
  });

  it("returns null for unparseable ids", () => {
    expect(parseNumericId("block:abc")).toBeNull();
    expect(parseNumericId("page:843")).toBeNull();
    expect(parseNumericId("843.5")).toBeNull();
  });
});

describe("resolveSourceIdToUuid", () => {
  beforeEach(() => {
    getBlock.mockReset();
  });

  it("returns UUID input unchanged without hitting the API", async () => {
    await expect(resolveSourceIdToUuid(UUID)).resolves.toBe(UUID);
    expect(getBlock).not.toHaveBeenCalled();
  });

  it("returns null for empty input", async () => {
    await expect(resolveSourceIdToUuid(null)).resolves.toBeNull();
    await expect(resolveSourceIdToUuid("")).resolves.toBeNull();
  });

  it("resolves a numeric id via the API and caches the result", async () => {
    getBlock.mockResolvedValue({ uuid: UUID });
    await expect(resolveSourceIdToUuid("block:9001")).resolves.toBe(UUID);

    // Second lookup is served from the cache
    getBlock.mockRejectedValue(new Error("should not be called"));
    await expect(resolveSourceIdToUuid("block:9001")).resolves.toBe(UUID);
  });

  it("caches null for ids that cannot be parsed", async () => {
    await expect(resolveSourceIdToUuid("page:9002")).resolves.toBeNull();
    expect(getBlock).not.toHaveBeenCalled();
    await expect(resolveSourceIdToUuid("page:9002")).resolves.toBeNull();
  });

  it("caches null when the API errors", async () => {
    getBlock.mockRejectedValue(new Error("boom"));
    await expect(resolveSourceIdToUuid("9003")).resolves.toBeNull();
    await expect(resolveSourceIdToUuid("9003")).resolves.toBeNull();
  });
});
