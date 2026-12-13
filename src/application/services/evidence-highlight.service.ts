import type { Issue } from "../../domain/evaluation/entity";
import type { HighlightPort } from "../ports/highlight-port";
import type { TextQuoteSelector, Suggestion } from "../../domain/evaluation/entity";
import { resolveSourceIdToUuid } from "./block-resolver";

const LOG_PREFIX = "[EvidenceHighlightService]";

type HighlightSelectorEntry = {
  selector: TextQuoteSelector;
  source_id?: string | null;
};

export class EvidenceHighlightService {
  private focusGeneration = 0;

  constructor(private highlightPort: HighlightPort) {}

  /**
   * Extracts text selectors from the given issue's evidence and suggestions,
   * resolving source_ids to UUIDs, and coordinates with the HighlightPort
   * to apply the visual highlights.
   *
   * Uses a generation counter so that if a newer `focusIssue` call starts
   * before this one finishes, the stale call bails out without touching the DOM.
   */
  public async focusIssue(blockId: string, issue: Issue): Promise<void> {
    const gen = ++this.focusGeneration;
    console.log(`${LOG_PREFIX} focusIssue() gen=${gen} blockId="${blockId}"`);

    // Collect all unique raw source_ids and resolve them in one pass
    const rawIds = this.collectRawSourceIds(issue);
    const resolvedMap = await this.resolveSourceIds(gen, rawIds);
    if (!resolvedMap) return;

    // Bail out if a newer call has started while we were resolving
    if (gen !== this.focusGeneration) {
      console.log(
        `${LOG_PREFIX} gen=${gen} cancelled after resolution (now gen=${this.focusGeneration})`,
      );
      return;
    }

    // Derive a single resolved source for suggestions from the first evidence entry
    const issueRawSourceId = this.firstEvidenceSourceId(issue);
    const issueResolvedSourceId = this.resolveSourceId(issueRawSourceId, resolvedMap);

    console.log(
      `${LOG_PREFIX} gen=${gen} issueRawSourceId="${issueRawSourceId}" => resolved="${issueResolvedSourceId}"`,
    );

    const highlightSelectors = [
      ...this.collectEvidenceSelectors(issue, resolvedMap),
      ...this.collectSuggestionSelectors(issue, issueResolvedSourceId),
    ];

    console.log(`${LOG_PREFIX} gen=${gen} applying ${highlightSelectors.length} selector(s)`);

    if (highlightSelectors.length > 0) {
      this.highlightPort.highlight(blockId, highlightSelectors);
    } else {
      this.highlightPort.clearHighlights();
    }
  }

  private collectRawSourceIds(issue: Issue): Set<string> {
    const rawIds = new Set<string>();
    if (issue.evidence) {
      for (const ev of issue.evidence) {
        if (ev.source_id) rawIds.add(ev.source_id);
      }
    }
    return rawIds;
  }

  /**
   * Resolves every raw source_id to its block UUID.
   * Returns `null` when a newer focus call superseded this one mid-resolution
   * (already logged); the caller must bail out without touching the DOM.
   */
  private async resolveSourceIds(
    gen: number,
    rawIds: Set<string>,
  ): Promise<Map<string, string | null> | null> {
    const resolvedMap = new Map<string, string | null>();
    for (const rawId of rawIds) {
      if (gen !== this.focusGeneration) {
        console.log(
          `${LOG_PREFIX} focusIssue() gen=${gen} cancelled (now gen=${this.focusGeneration})`,
        );
        return null;
      }
      resolvedMap.set(rawId, await resolveSourceIdToUuid(rawId));
    }
    return resolvedMap;
  }

  private firstEvidenceSourceId(issue: Issue): string | null {
    return issue.evidence?.[0]?.source_id ?? null;
  }

  private resolveSourceId(
    rawId: string | null,
    resolvedMap: Map<string, string | null>,
  ): string | null {
    return rawId ? (resolvedMap.get(rawId) ?? null) : null;
  }

  private collectEvidenceSelectors(
    issue: Issue,
    resolvedMap: Map<string, string | null>,
  ): HighlightSelectorEntry[] {
    const selectors: HighlightSelectorEntry[] = [];
    if (issue.evidence) {
      for (const ev of issue.evidence) {
        const resolvedId = this.resolveSourceId(ev.source_id, resolvedMap);
        for (const sel of ev.selectors) {
          selectors.push({ selector: sel, source_id: resolvedId });
        }
      }
    }
    return selectors;
  }

  private collectSuggestionSelectors(
    issue: Issue,
    issueResolvedSourceId: string | null,
  ): HighlightSelectorEntry[] {
    const selectors: HighlightSelectorEntry[] = [];
    if (issue.suggestions) {
      for (const sug of issue.suggestions) {
        if (sug.selector) {
          selectors.push({
            selector: sug.selector,
            source_id: issueResolvedSourceId,
          });
        }
      }
    }
    return selectors;
  }

  /**
   * Clears any active issue focus and removes all highlights.
   */
  public clearFocus(): void {
    ++this.focusGeneration;
    this.highlightPort.clearHighlights();
  }

  /**
   * Previews a specific suggestion by applying inline DOM modifications.
   * @param blockId The UUID of the block that owns the evaluation.
   * @param suggestion The suggestion to preview.
   * @param rawSourceId Optional raw source_id (e.g. "block:843") of the child block
   *   where the suggestion text actually lives.
   */
  public async previewSuggestion(
    blockId: string,
    suggestion: Suggestion,
    rawSourceId?: string | null,
  ): Promise<void> {
    console.log(
      `${LOG_PREFIX} previewSuggestion() blockId="${blockId}" rawSourceId="${rawSourceId}" exact="${suggestion.selector?.exact}"`,
    );
    const resolvedId = await resolveSourceIdToUuid(rawSourceId);
    const targetId = resolvedId ?? blockId;
    console.log(`${LOG_PREFIX} previewSuggestion() resolved target="${targetId}"`);
    this.highlightPort.previewSuggestion(targetId, suggestion);
  }

  /**
   * Removes all active previews and restores original DOM content
   */
  public clearPreview(): void {
    this.highlightPort.clearPreview();
  }
}
