import { describe, expect, it } from "vitest";
import { parseMarkerVersionValue, parseVersionValue } from "./init-data.service";

describe("parseVersionValue", () => {
  it("parses numeric strings and numbers", () => {
    expect(parseVersionValue("3")).toBe(3);
    expect(parseVersionValue(12)).toBe(12);
    expect(parseVersionValue(" 7 ")).toBe(7);
  });

  it("falls back to 0 for invalid or missing versions", () => {
    expect(parseVersionValue("not-a-number")).toBe(0);
    expect(parseVersionValue(true)).toBe(0);
    expect(parseVersionValue(undefined)).toBe(0);
  });
});

describe("parseMarkerVersionValue", () => {
  it("treats legacy boolean markers as version 0", () => {
    expect(parseMarkerVersionValue(true)).toBe(0);
    expect(parseMarkerVersionValue("true")).toBe(0);
  });

  it("parses numeric marker values and rejects garbage", () => {
    expect(parseMarkerVersionValue("2")).toBe(2);
    expect(parseMarkerVersionValue("garbage")).toBe(0);
  });
});
