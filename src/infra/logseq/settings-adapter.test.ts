import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LogseqSettingsAdapter } from "./settings-adapter";

describe("LogseqSettingsAdapter.get", () => {
  let adapter: LogseqSettingsAdapter;

  beforeEach(() => {
    adapter = new LogseqSettingsAdapter();
    delete (window as any).logseq;
  });

  afterEach(() => {
    delete (window as any).logseq;
  });

  it("returns the default when window.logseq is absent", () => {
    expect(adapter.get("theme", "dark")).toBe("dark");
  });

  it("returns the default when logseq has no settings object", () => {
    (window as any).logseq = {};
    expect(adapter.get("theme", "dark")).toBe("dark");
  });

  it("returns the default when the key is missing", () => {
    (window as any).logseq = { settings: { other: "x" } };
    expect(adapter.get("theme", "dark")).toBe("dark");
  });

  it("returns the default when the value is null or undefined", () => {
    (window as any).logseq = { settings: { theme: null, mode: undefined } };
    expect(adapter.get("theme", "dark")).toBe("dark");
    expect(adapter.get("mode", "light")).toBe("light");
  });

  it("returns stored values including falsy non-null ones", () => {
    (window as any).logseq = {
      settings: { count: 0, label: "", flag: false, name: "demo" },
    };
    expect(adapter.get<number>("count", 5)).toBe(0);
    expect(adapter.get<string>("label", "x")).toBe("");
    expect(adapter.get<boolean>("flag", true)).toBe(false);
    expect(adapter.get<string>("name")).toBe("demo");
  });

  it("returns undefined when the key is missing and no default is given", () => {
    (window as any).logseq = { settings: {} };
    expect(adapter.get("missing")).toBeUndefined();
  });
});
