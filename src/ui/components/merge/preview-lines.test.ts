import { describe, expect, it } from "vitest";
import {
  collectSegments,
  computePreviewLines,
  isEmptyLine,
  splitSegments,
} from "./preview-lines";

describe("collectSegments", () => {
  it("drops removed segments and tags additions", () => {
    const segments = collectSegments("hello world", "hello brave world");
    expect(segments.every((s) => s.type === "common" || s.type === "added")).toBe(true);
    expect(segments.some((s) => s.text.includes("brave") && s.type === "added")).toBe(true);
    expect(segments.some((s) => s.text.includes("hello"))).toBe(true);
  });

  it("marks entirely new text as added", () => {
    const segments = collectSegments("", "new text");
    expect(segments).toEqual([{ text: "new text", type: "added" }]);
  });
});

describe("splitSegments", () => {
  it("splits segments on newlines into numbered lines", () => {
    const lines = splitSegments([
      { text: "one\ntwo", type: "common" },
      { text: "three", type: "added" },
    ]);
    expect(lines).toEqual([
      { lineNumber: 1, segments: [{ text: "one", type: "common" }] },
      {
        lineNumber: 2,
        segments: [{ text: "two", type: "common" }, { text: "three", type: "added" }],
      },
    ]);
  });

  it("keeps an empty first part of a leading newline", () => {
    const lines = splitSegments([{ text: "\nx", type: "common" }]);
    expect(lines[0]).toEqual({ lineNumber: 1, segments: [{ text: "", type: "common" }] });
    expect(lines[1].segments).toEqual([{ text: "x", type: "common" }]);
  });

  it("falls back to a single blank line when empty", () => {
    expect(splitSegments([])).toEqual([
      { lineNumber: 1, segments: [{ text: "", type: "common" }] },
    ]);
  });
});

describe("computePreviewLines", () => {
  it("returns empty for two empty inputs", () => {
    expect(computePreviewLines("", "")).toEqual([]);
  });

  it("numbers all lines of added multiline content", () => {
    const lines = computePreviewLines("", "a\nb");
    expect(lines.map((l) => l.lineNumber)).toEqual([1, 2]);
    expect(isEmptyLine(lines[0])).toBe(false);
  });

  it("produces a blank placeholder when all diff segments are removed", () => {
    const lines = computePreviewLines("x", "");
    expect(lines).toEqual([
      { lineNumber: 1, segments: [{ text: "", type: "common" }] },
    ]);
    expect(isEmptyLine(lines[0])).toBe(true);
  });
});
