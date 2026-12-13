import * as Diff from "diff";

type PreviewSegment = {
  text: string;
  type: "common" | "added";
};

export type PreviewLine = {
  lineNumber: number;
  segments: PreviewSegment[];
};

/** Collect non-removed diff segments, tagging additions. */
export function collectSegments(oldText: string, newText: string): PreviewSegment[] {
  const segments: PreviewSegment[] = [];
  for (const change of Diff.diffWords(oldText, newText)) {
    if (change.removed) continue;
    segments.push({
      text: change.value,
      type: change.added ? "added" : "common",
    });
  }
  return segments;
}

class LineBuilder {
  private lines: PreviewLine[] = [];
  private current: PreviewSegment[] = [];
  private lineNum = 1;

  append(segment: PreviewSegment) {
    const parts = segment.text.split("\n");
    parts.forEach((part, i) => {
      if (i > 0) this.nextLine();
      if (part.length > 0 || i === 0) {
        this.current.push({ text: part, type: segment.type });
      }
    });
  }

  nextLine() {
    this.lines.push({ lineNumber: this.lineNum, segments: this.current });
    this.lineNum++;
    this.current = [];
  }

  finish(): PreviewLine[] {
    if (this.current.length > 0) this.nextLine();
    if (this.lines.length === 0) {
      this.lines.push({
        lineNumber: 1,
        segments: [{ text: "", type: "common" }],
      });
    }
    return this.lines;
  }
}

/** Split diff segments into numbered preview lines on newlines. */
export function splitSegments(segments: PreviewSegment[]): PreviewLine[] {
  const builder = new LineBuilder();
  for (const segment of segments) {
    builder.append(segment);
  }
  return builder.finish();
}

/** Compute word-diff preview lines for original vs new content. */
export function computePreviewLines(
  originalContent: string,
  content: string,
): PreviewLine[] {
  const oldText = originalContent || "";
  const newText = content || "";
  if (!oldText && !newText) return [];
  return splitSegments(collectSegments(oldText, newText));
}

/** A line that renders as blank (no visible segments). */
export function isEmptyLine(line: PreviewLine): boolean {
  return (
    line.segments.length === 0 ||
    (line.segments.length === 1 && line.segments[0].text === "")
  );
}
