import type { TextQuoteSelector } from "../../domain/evaluation/entity";

interface MatchResult {
  startOffset: number;
  endOffset: number;
  matchScore: number;
}

/**
 * Normalizes text for searching by removing non-alphanumeric characters,
 * converting to lowercase, and normalizing unicode (e.g. stripping accents).
 * @param text The original text
 * @returns An object containing the normalized string and a mapping array
 *          where map[i] is the original index of the i-th character in the normalized string.
 */
export function normalizeTextWithMap(text: string): { normalized: string; map: number[] } {
  const normalizedChars: string[] = [];
  const map: number[] = [];

  // Normalize to NFD and strip diacritics
  const nfdText = text.normalize("NFD");

  // We walk the original string but map from the stripped NFD string index
  // back to the original text index.
  // For simplicity, we assume 1 NFD base char corresponds to 1 original char (mostly true),
  // but diacritics will map to the original char index as well (though they are stripped).
  // A more robust approach just walks the original string, normalizes each char,
  // and decides whether to keep it.

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    // Normalize single character
    const normalizedChar = char
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

    // Check if it's alphanumeric
    if (/^[a-z0-9]$/.test(normalizedChar)) {
      normalizedChars.push(normalizedChar);
      map.push(i);
    }
  }

  return {
    normalized: normalizedChars.join(""),
    map,
  };
}

/**
 * Normalizes a simple string for search comparison
 */
function normalizeSimple(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

interface Candidate {
  startIdx: number;
  endIdx: number;
  score: number;
}

// How much of the prefix matches the text immediately preceding the match?
function scorePrefixContext(
  haystack: string,
  prefix: string,
  matchIdx: number,
): number {
  const availablePrefixLen = Math.min(prefix.length, matchIdx);
  if (availablePrefixLen === 0) {
    return 0;
  }
  const actualPrefix = haystack.substring(matchIdx - availablePrefixLen, matchIdx);
  const expectedPrefix = prefix.substring(prefix.length - availablePrefixLen);
  return actualPrefix === expectedPrefix ? availablePrefixLen : 0;
}

// How much of the suffix matches the text immediately following the match?
function scoreSuffixContext(
  haystack: string,
  suffix: string,
  matchIdx: number,
  needleLen: number,
): number {
  const haystackEndIdx = matchIdx + needleLen;
  const availableSuffixLen = Math.min(suffix.length, haystack.length - haystackEndIdx);
  if (availableSuffixLen === 0) {
    return 0;
  }
  const actualSuffix = haystack.substring(haystackEndIdx, haystackEndIdx + availableSuffixLen);
  const expectedSuffix = suffix.substring(0, availableSuffixLen);
  return actualSuffix === expectedSuffix ? availableSuffixLen : 0;
}

function scoreCandidate(
  haystack: string,
  matchIdx: number,
  needleLen: number,
  prefix: string,
  suffix: string,
): number {
  let score = 0;
  if (prefix) {
    score += scorePrefixContext(haystack, prefix, matchIdx);
  }
  if (suffix) {
    score += scoreSuffixContext(haystack, suffix, matchIdx, needleLen);
  }
  return score;
}

// Find all occurrences of the needle in the haystack
function findCandidates(
  haystack: string,
  needle: string,
  prefix: string,
  suffix: string,
): Candidate[] {
  const candidates: Candidate[] = [];
  let searchIdx = 0;
  while (searchIdx < haystack.length) {
    const matchIdx = haystack.indexOf(needle, searchIdx);
    if (matchIdx === -1) {
      break;
    }

    candidates.push({
      startIdx: matchIdx,
      endIdx: matchIdx + needle.length - 1,
      score: scoreCandidate(haystack, matchIdx, needle.length, prefix, suffix),
    });

    searchIdx = matchIdx + 1; // move forward to find overlapping or subsequent matches
  }
  return candidates;
}

/**
 * Finds the best match for a TextQuoteSelector in the given plain text.
 * Uses a fuzzy matching approach that ignores punctuation, casing, and whitespace.
 */
export function findBestMatch(text: string, selector: TextQuoteSelector): MatchResult | null {
  if (!selector.exact || text.length === 0) {
    return null;
  }

  const { normalized: haystack, map: haystackMap } = normalizeTextWithMap(text);
  const needle = normalizeSimple(selector.exact);

  if (needle.length === 0 || haystack.length === 0) {
    return null;
  }

  const prefix = selector.prefix ? normalizeSimple(selector.prefix) : "";
  const suffix = selector.suffix ? normalizeSimple(selector.suffix) : "";

  const candidates = findCandidates(haystack, needle, prefix, suffix);

  if (candidates.length === 0) {
    return null; // No match found
  }

  // Sort by score descending
  candidates.sort((a, b) => b.score - a.score);

  // Pick the best match
  const best = candidates[0];

  // Map the normalized indices back to original string indices
  const origStart = haystackMap[best.startIdx];
  // For the end index, we want the point *after* the last character,
  // so we take the original index of the last character, and add 1
  // (with a small caveat for diacritics/multi-byte chars, but `text[map_idx]` is usually 1 JS char)
  const origEnd = haystackMap[best.endIdx] + 1;

  // Expand to include surrounding non-alphanumeric characters in the exact match
  // if the exact match originally had them at boundaries.
  const expandedStart = expandBoundaryBackward(text, origStart, selector.exact);
  const expandedEnd = expandBoundaryForward(text, origEnd, selector.exact);

  return {
    startOffset: expandedStart,
    endOffset: expandedEnd,
    matchScore: best.score,
  };
}

function isAlphaNormalized(char: string): boolean {
  return /^[a-z0-9]$/i.test(char.normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
}

// The run of non-alphanumeric characters at the start of the exact match
// (to prevent gobbling trailing punctuation that is NOT in the selector.exact).
function leadingNonAlphaOf(exact: string): string {
  let idx = 0;
  while (idx < exact.length && !isAlphaNormalized(exact[idx])) {
    idx++;
  }
  return exact.substring(0, idx);
}

function trailingNonAlphaOf(exact: string): string {
  let idx = exact.length - 1;
  while (idx >= 0 && !isAlphaNormalized(exact[idx])) {
    idx--;
  }
  return exact.substring(idx + 1);
}

// Only expand backwards if the text immediately preceding start matches the
// leading non-alphanumeric part of exact (ignoring spaces).
function expandBoundaryBackward(text: string, start: number, exact: string): number {
  let expandedStart = start;
  let charsToMatch = leadingNonAlphaOf(exact).replace(/\s/g, "");
  while (expandedStart > 0 && charsToMatch.length > 0) {
    const prevChar = text[expandedStart - 1];
    if (/\s/.test(prevChar)) {
      expandedStart--;
      continue;
    }
    if (prevChar === charsToMatch[charsToMatch.length - 1]) {
      charsToMatch = charsToMatch.substring(0, charsToMatch.length - 1);
      expandedStart--;
    } else {
      break;
    }
  }
  return expandedStart;
}

// Expand forwards over the trailing non-alphanumeric part of exact (ignoring spaces).
function expandBoundaryForward(text: string, end: number, exact: string): number {
  let expandedEnd = end;
  let charsToMatch = trailingNonAlphaOf(exact).replace(/\s/g, "");
  while (expandedEnd < text.length && charsToMatch.length > 0) {
    const nextChar = text[expandedEnd];
    if (/\s/.test(nextChar)) {
      expandedEnd++;
      continue;
    }
    if (nextChar === charsToMatch[0]) {
      charsToMatch = charsToMatch.substring(1);
      expandedEnd++;
    } else {
      break;
    }
  }
  return expandedEnd;
}
