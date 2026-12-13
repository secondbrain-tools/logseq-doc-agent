import type { TextQuoteSelector, Suggestion } from "../../domain/evaluation/entity";
import type { HighlightPort } from "../../application/ports/highlight-port";
import { findBestMatch } from "./text-highlight-matcher";
import * as Diff from "diff";
import { computeUnifiedParts } from "../../ui/components/merge/diff-utils";

const LOG_PREFIX = "[TextHighlighter]";
type TextNodeMapping = { node: Text; startInPlain: number; endInPlain: number };
type HighlightRange = { node: Text; startOffset: number; endOffset: number };
type MatchInTextNodes = { textNodes: TextNodeMapping[]; startOffset: number; endOffset: number };
type BlockSelector = { selector: TextQuoteSelector; source_id?: string | null };

export class TextHighlighter implements HighlightPort {
  private activeHighlights: HTMLElement[] = [];
  private activePreviewElements: HTMLElement[] = [];

  /**
   * Gets the main document (parent if in iframe, else current)
   */
  private getDocument(): Document {
    return window.parent?.document || window.top?.document || document;
  }

  /**
   * Finds the DOM element for a given block ID
   */
  private getBlockElement(blockId: string): HTMLElement | null {
    const doc = this.getDocument();
    const el = doc.querySelector(`div[blockid="${blockId}"]`);
    console.log(`${LOG_PREFIX} getBlockElement("${blockId}") =>`, el ? "found" : "NOT FOUND");
    return el as HTMLElement | null;
  }

  /**
   * Resolves a source_id to a concrete UUID.
   * If source_id is null/undefined, returns the fallback (parent) blockId.
   */
  private resolveTargetBlockId(fallbackBlockId: string, sourceId?: string | null): string {
    const resolved = sourceId || fallbackBlockId;
    console.log(
      `${LOG_PREFIX} resolveTargetBlockId(fallback="${fallbackBlockId}", sourceId=${sourceId}) => "${resolved}"`,
    );
    return resolved;
  }

  /**
   * Gets all text-bearing containers within a block element.
   * Logseq splits block content across multiple containers:
   * - `.block-content-inner` contains the first line
   * - `.block-body` contains multi-line continuation content
   * We search across all of them by collecting text from the block-content div itself,
   * excluding property elements and child block containers.
   */
  private getTextContainers(blockEl: HTMLElement): HTMLElement[] {
    const containers: HTMLElement[] = [];

    // Primary: .block-content-inner (first line of content)
    const contentInner = blockEl.querySelector(".block-content-inner");
    if (contentInner) containers.push(contentInner as HTMLElement);

    // Secondary: .block-body (multi-line content)
    const blockBody = blockEl.querySelector(".block-body");
    if (blockBody) containers.push(blockBody as HTMLElement);

    console.log(
      `${LOG_PREFIX} getTextContainers => found ${containers.length} container(s): [${containers.map((c) => c.className).join(", ")}]`,
    );
    return containers;
  }

  /**
   * Collects text nodes and builds a plain-text map across one or more containers.
   * @param doc The document
   * @param containers Containers to walk
   * @param skipProperties If true, skips nodes inside .block-properties
   */
  private collectTextNodes(
    doc: Document,
    containers: Iterable<HTMLElement>,
    skipProperties: boolean = false,
  ): { textNodes: TextNodeMapping[]; plainText: string } {
    const textNodes: TextNodeMapping[] = [];
    let plainText = "";

    for (const container of containers) {
      const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT, (node) => {
        if (skipProperties) {
          let parent = node.parentElement;
          while (parent && parent !== container) {
            if (parent.classList.contains("block-properties")) {
              return NodeFilter.FILTER_REJECT;
            }
            parent = parent.parentElement;
          }
        }
        return NodeFilter.FILTER_ACCEPT;
      });
      let currentNode = walker.nextNode();

      while (currentNode) {
        const content = currentNode.textContent || "";
        const start = plainText.length;
        plainText += content;
        textNodes.push({
          node: currentNode as Text,
          startInPlain: start,
          endInPlain: plainText.length,
        });
        currentNode = walker.nextNode();
      }
    }

    return { textNodes, plainText };
  }

  /**
   * Maps a plain-text match back to the affected text node ranges.
   */
  private getHighlightRanges(
    textNodes: TextNodeMapping[],
    startOffset: number,
    endOffset: number,
  ): HighlightRange[] {
    const rangesToHighlight: HighlightRange[] = [];
    let currentMatchOffset = startOffset;

    for (const tn of textNodes) {
      if (currentMatchOffset >= endOffset) break;

      if (tn.endInPlain > currentMatchOffset) {
        const nodeStartOffset = Math.max(0, currentMatchOffset - tn.startInPlain);
        const matchEndInNode = Math.min(endOffset, tn.endInPlain);
        const nodeEndOffset = matchEndInNode - tn.startInPlain;

        if (nodeEndOffset > nodeStartOffset) {
          rangesToHighlight.push({
            node: tn.node,
            startOffset: nodeStartOffset,
            endOffset: nodeEndOffset,
          });
        }
        currentMatchOffset = matchEndInNode;
      }
    }

    return rangesToHighlight;
  }

  /**
   * Highlights text ranges in the specified block based on the selectors.
   * Handles multiple selectors, and child block references.
   */
  public highlight(parentBlockId: string, selectors: BlockSelector[]): void {
    console.log(
      `${LOG_PREFIX} highlight() called with parentBlockId="${parentBlockId}", ${selectors.length} selector(s)`,
    );
    this.clearHighlights();

    const doc = this.getDocument();
    let scrollTarget: HTMLElement | null = null;

    for (const { selector, source_id } of selectors) {
      console.log(
        `${LOG_PREFIX} Processing selector: exact="${selector.exact}", prefix="${selector.prefix}", suffix="${selector.suffix}", source_id=${source_id}`,
      );

      const highlights = this.highlightSelector(doc, parentBlockId, selector, source_id);
      this.activeHighlights.push(...highlights);
      if (highlights.length > 0 && !scrollTarget) {
        scrollTarget = highlights[0];
      }
    }

    this.scrollToElement(scrollTarget);

    console.log(
      `${LOG_PREFIX} highlight() complete. ${this.activeHighlights.length} highlight(s) applied.`,
    );
  }

  /**
   * Smoothly scrolls the given element to the center of the viewport, if any.
   */
  private scrollToElement(el: HTMLElement | null): void {
    if (el && el.scrollIntoView) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  /**
   * Highlights one selector within its resolved target block.
   * Returns the created highlights (empty when nothing matched).
   */
  private highlightSelector(
    doc: Document,
    parentBlockId: string,
    selector: TextQuoteSelector,
    source_id?: string | null,
  ): HTMLElement[] {
    const targetBlockId = this.resolveTargetBlockId(parentBlockId, source_id);
    const blockEl = this.getBlockElement(targetBlockId);

    // If the block element doesn't exist (e.g. collapsed or virtualized out of view), we skip gracefully
    if (!blockEl) {
      console.warn(`${LOG_PREFIX} Block element not found for id="${targetBlockId}", skipping.`);
      return [];
    }

    return this.highlightInBlock(doc, targetBlockId, blockEl, selector);
  }

  /**
   * Highlights a selector inside one block: per-container first, then the
   * combined text of all containers, then descendant blocks as a last resort.
   */
  private highlightInBlock(
    doc: Document,
    targetBlockId: string,
    blockEl: HTMLElement,
    selector: TextQuoteSelector,
  ): HTMLElement[] {
    const containers = this.getTextContainers(blockEl);
    if (containers.length === 0) {
      console.warn(`${LOG_PREFIX} No text containers found in block "${targetBlockId}", skipping.`);
      return [];
    }

    const highlights = this.highlightInContainers(doc, containers, selector);
    if (highlights.length > 0) return highlights;

    return this.highlightInDescendants(doc, targetBlockId, blockEl, selector);
  }

  /**
   * Tries each container individually, then falls back to the combined text
   * of all containers (for matches that span container boundaries).
   */
  private highlightInContainers(
    doc: Document,
    containers: HTMLElement[],
    selector: TextQuoteSelector,
  ): HTMLElement[] {
    for (const container of containers) {
      const highlights = this.highlightSelectorInContainer(doc, container, selector);
      if (highlights.length > 0) return highlights;
    }

    console.log(`${LOG_PREFIX} No match in individual containers, trying combined text search...`);
    return this.highlightSelectorAcrossContainers(doc, containers, selector);
  }

  /**
   * Last resort: the LLM's source_id may point to a parent block while the
   * text lives in one of its children. Walk all descendant div[blockid] elements.
   */
  private highlightInDescendants(
    doc: Document,
    targetBlockId: string,
    blockEl: HTMLElement,
    selector: TextQuoteSelector,
  ): HTMLElement[] {
    console.log(`${LOG_PREFIX} No match in block containers, searching descendant blocks...`);
    const highlights = this.highlightSelectorInDescendants(doc, blockEl, selector);

    if (highlights.length === 0) {
      console.warn(
        `${LOG_PREFIX} No match found for selector exact="${selector.exact}" in block "${targetBlockId}" or any of its descendants`,
      );
    }
    return highlights;
  }

  /**
   * Returns all descendant div[blockid] elements within the given block element,
   * in DOM order. Used as a fallback when the LLM's source_id points to a parent
   * block but the target text actually lives in one of its children.
   */
  private getDescendantBlockElements(blockEl: HTMLElement): HTMLElement[] {
    return Array.from(blockEl.querySelectorAll("div[blockid]")) as HTMLElement[];
  }

  /**
   * Tries to highlight the selector in each descendant block of blockEl.
   * Stops and returns highlights from the first descendant where a match is found.
   */
  private highlightSelectorInDescendants(
    doc: Document,
    blockEl: HTMLElement,
    selector: TextQuoteSelector,
  ): HTMLElement[] {
    const descendants = this.getDescendantBlockElements(blockEl);
    console.log(
      `${LOG_PREFIX} Searching ${descendants.length} descendant block(s) for exact="${selector.exact.substring(0, 60)}"`,
    );

    for (const descendant of descendants) {
      const containers = this.getTextContainers(descendant);
      if (containers.length === 0) continue;

      for (const container of containers) {
        const highlights = this.highlightSelectorInContainer(doc, container, selector);
        if (highlights.length > 0) {
          console.log(
            `${LOG_PREFIX} Match found in descendant block "${descendant.getAttribute("blockid")}"`,
          );
          return highlights;
        }
      }

      const combined = this.highlightSelectorAcrossContainers(doc, containers, selector);
      if (combined.length > 0) {
        console.log(
          `${LOG_PREFIX} Match found (combined) in descendant block "${descendant.getAttribute("blockid")}"`,
        );
        return combined;
      }
    }

    return [];
  }

  /**
   * Tries to find a text match in each descendant block of blockEl.
   * Stops and returns the first match found.
   */
  private findMatchInDescendants(
    doc: Document,
    blockEl: HTMLElement,
    selector: TextQuoteSelector,
  ): MatchInTextNodes | null {
    const descendants = this.getDescendantBlockElements(blockEl);
    console.log(
      `${LOG_PREFIX} Searching ${descendants.length} descendant block(s) for preview match exact="${selector.exact.substring(0, 60)}"`,
    );

    for (const descendant of descendants) {
      const containers = this.getTextContainers(descendant);
      if (containers.length === 0) continue;

      const match = this.findMatchInContainers(doc, containers, selector);
      if (match) {
        console.log(
          `${LOG_PREFIX} Preview match found in descendant block "${descendant.getAttribute("blockid")}"`,
        );
        return match;
      }
    }

    return null;
  }

  /**
   * Searches across multiple containers by combining their text content
   */
  private highlightSelectorAcrossContainers(
    doc: Document,
    containers: HTMLElement[],
    selector: TextQuoteSelector,
  ): HTMLElement[] {
    const { textNodes, plainText } = this.collectTextNodes(doc, containers);

    console.log(
      `${LOG_PREFIX} Combined text (${plainText.length} chars): "${plainText.substring(0, 200)}${plainText.length > 200 ? "..." : ""}"`,
    );

    const match = findBestMatch(plainText, selector);
    if (!match) {
      console.log(`${LOG_PREFIX} findBestMatch returned null for combined text`);
      return [];
    }

    console.log(
      `${LOG_PREFIX} Combined match found at [${match.startOffset}, ${match.endOffset}]: "${plainText.substring(match.startOffset, match.endOffset)}"`,
    );
    return this.applyHighlightRanges(doc, textNodes, match.startOffset, match.endOffset);
  }

  /**
   * Finds text nodes in a container and applies the highlight
   */
  private highlightSelectorInContainer(
    doc: Document,
    container: HTMLElement,
    selector: TextQuoteSelector,
  ): HTMLElement[] {
    const { textNodes, plainText } = this.collectTextNodes(doc, [container], true);

    console.log(
      `${LOG_PREFIX} Container "${container.className}" text (${plainText.length} chars): "${plainText.substring(0, 200)}${plainText.length > 200 ? "..." : ""}"`,
    );

    const match = findBestMatch(plainText, selector);
    if (!match) {
      console.log(
        `${LOG_PREFIX} findBestMatch returned null for container "${container.className}"`,
      );
      return [];
    }

    console.log(
      `${LOG_PREFIX} Match found at [${match.startOffset}, ${match.endOffset}] in "${container.className}": "${plainText.substring(match.startOffset, match.endOffset)}"`,
    );
    return this.applyHighlightRanges(doc, textNodes, match.startOffset, match.endOffset);
  }

  /**
   * Given text nodes and a match range, wraps the matched text in <mark> elements
   */
  private applyHighlightRanges(
    doc: Document,
    textNodes: TextNodeMapping[],
    startOffset: number,
    endOffset: number,
  ): HTMLElement[] {
    const highlightsCreated: HTMLElement[] = [];
    const rangesToHighlight = this.getHighlightRanges(textNodes, startOffset, endOffset);

    // Apply highlights backwards so we don't invalidate earlier node references
    for (let i = rangesToHighlight.length - 1; i >= 0; i--) {
      const r = rangesToHighlight[i];
      try {
        const range = doc.createRange();
        range.setStart(r.node, r.startOffset);
        range.setEnd(r.node, r.endOffset);

        const mark = doc.createElement("mark");
        mark.className = "lda-highlight";
        range.surroundContents(mark);
        highlightsCreated.push(mark);
      } catch (e) {
        console.warn(`${LOG_PREFIX} Failed to apply highlight range`, e);
      }
    }

    return highlightsCreated.reverse(); // Return in document order
  }

  /**
   * Removes all active highlights
   */
  public clearHighlights(): void {
    if (this.activeHighlights.length > 0) {
      console.log(
        `${LOG_PREFIX} clearHighlights() removing ${this.activeHighlights.length} highlight(s)`,
      );
    }
    for (const highlight of this.activeHighlights) {
      if (highlight.parentNode) {
        const parent = highlight.parentNode;
        while (highlight.firstChild) {
          parent.insertBefore(highlight.firstChild, highlight);
        }
        parent.removeChild(highlight);
      }
    }
    this.activeHighlights = [];
  }

  /**
   * Finds text nodes and offset range for a selector across the given containers
   * using the same fallback logic as highlighting.
   */
  private findMatchInContainers(
    doc: Document,
    containers: HTMLElement[],
    selector: TextQuoteSelector,
  ): MatchInTextNodes | null {
    // Try each container individual first
    for (const container of containers) {
      const { textNodes, plainText } = this.collectTextNodes(doc, [container], true);

      const match = findBestMatch(plainText, selector);
      if (match) {
        return { textNodes, startOffset: match.startOffset, endOffset: match.endOffset };
      }
    }

    // Fallback: cross-container matching
    const { textNodes: combinedTextNodes, plainText: combinedPlainText } = this.collectTextNodes(
      doc,
      containers,
      true,
    );

    const match = findBestMatch(combinedPlainText, selector);
    if (match) {
      return {
        textNodes: combinedTextNodes,
        startOffset: match.startOffset,
        endOffset: match.endOffset,
      };
    }

    return null;
  }

  private buildReplacementPreviewWrapper(
    doc: Document,
    originalText: string,
    proposedText: string,
  ): HTMLElement {
    const wordDiff = Diff.diffWords(originalText, proposedText);
    const unifiedParts = computeUnifiedParts(wordDiff, 0);

    const wrapper = doc.createElement("span");
    wrapper.setAttribute("data-lda-preview-wrapper", "true");
    wrapper.className = "lda-highlight-preview";

    for (const part of unifiedParts) {
      if (part.type === "replacement") {
        wrapper.appendChild(this.buildReplacementPart(doc, part.addedText, part.removedText));
      } else {
        wrapper.appendChild(this.buildPlainPart(doc, part));
      }
    }

    return wrapper;
  }

  /**
   * Builds a unified-replacement container holding the added and removed words.
   */
  private buildReplacementPart(
    doc: Document,
    addedText: string | undefined,
    removedText: string | undefined,
  ): HTMLElement {
    const container = doc.createElement("span");
    container.className = "unified-replacement lda-highlight-preview";

    const addedSpan = doc.createElement("span");
    addedSpan.className = "unified-added";
    addedSpan.textContent = addedText || "";

    const removedSpan = doc.createElement("span");
    removedSpan.className = "unified-removed";
    removedSpan.textContent = removedText || "";

    container.appendChild(addedSpan);
    container.appendChild(removedSpan);
    return container;
  }

  /**
   * Builds a plain span for a common, added, or removed diff part.
   */
  private buildPlainPart(doc: Document, part: { type: string; text?: string }): HTMLElement {
    const span = doc.createElement("span");
    span.textContent = part.text || "";

    if (part.type === "added") {
      span.className = "unified-added lda-highlight-preview";
    } else if (part.type === "removed") {
      span.className = "unified-removed lda-highlight-preview";
    }

    return span;
  }

  private applyReplacementPreview(
    doc: Document,
    rangesToHighlight: HighlightRange[],
    proposedText: string,
  ): HTMLElement | null {
    const originalText = rangesToHighlight
      .map((r) => r.node.textContent?.substring(r.startOffset, r.endOffset) || "")
      .join("");
    const wrapper = this.buildReplacementPreviewWrapper(doc, originalText, proposedText);

    try {
      const fullRange = doc.createRange();
      const first = rangesToHighlight[0];
      const last = rangesToHighlight[rangesToHighlight.length - 1];
      fullRange.setStart(first.node, first.startOffset);
      fullRange.setEnd(last.node, last.endOffset);

      fullRange.deleteContents();
      fullRange.insertNode(wrapper);

      this.activePreviewElements.push(wrapper);
      return wrapper;
    } catch (e) {
      console.warn(`${LOG_PREFIX} Failed to apply stacked preview`, e);
      return null;
    }
  }

  private applySimplePreview(
    doc: Document,
    rangesToHighlight: HighlightRange[],
    op: Suggestion["op"],
    proposedText: string | null,
  ): HTMLElement | null {
    let nodeToScrollTo: HTMLElement | null = null;

    // Apply backwards so we don't invalidate earlier node references
    for (let i = rangesToHighlight.length - 1; i >= 0; i--) {
      const mark = this.applySimplePreviewAtRange(doc, rangesToHighlight, i, op, proposedText);
      if (mark && !nodeToScrollTo) nodeToScrollTo = mark;
    }

    return nodeToScrollTo;
  }

  /**
   * Applies one op's preview mark at ranges[index]; returns null when the op
   * does not target that range or the DOM mutation failed.
   */
  private applySimplePreviewAtRange(
    doc: Document,
    ranges: HighlightRange[],
    index: number,
    op: Suggestion["op"],
    proposedText: string | null,
  ): HTMLElement | null {
    try {
      return this.previewOpAtRange(doc, ranges, index, op, proposedText);
    } catch (e) {
      console.warn(`${LOG_PREFIX} Failed to apply suggestion preview`, e);
      return null;
    }
  }

  /**
   * Returns the preview mark for ranges[index] under the given op, or null when
   * the op does not produce a mark there (e.g. inserts apply to edge ranges only).
   */
  private previewOpAtRange(
    doc: Document,
    ranges: HighlightRange[],
    index: number,
    op: Suggestion["op"],
    proposedText: string | null,
  ): HTMLElement | null {
    if (op === "delete") return this.previewDeleteRange(doc, ranges[index]);
    if (op === "insert_before") return this.previewInsertBeforeRange(doc, ranges, index, proposedText);
    if (op === "insert_after") return this.previewInsertAfterRange(doc, ranges, index, proposedText);
    return null;
  }

  /**
   * Wraps the delete-target range in a preview delete mark.
   */
  private previewDeleteRange(doc: Document, target: HighlightRange): HTMLElement {
    const range = doc.createRange();
    range.setStart(target.node, target.startOffset);
    range.setEnd(target.node, target.endOffset);

    const deleteMark = doc.createElement("mark");
    deleteMark.className = "lda-highlight lda-highlight-preview lda-preview-delete";
    range.surroundContents(deleteMark);
    this.activePreviewElements.push(deleteMark);
    return deleteMark;
  }

  /**
   * Inserts the proposed text before the first matched range.
   */
  private previewInsertBeforeRange(
    doc: Document,
    ranges: HighlightRange[],
    index: number,
    proposedText: string | null,
  ): HTMLElement | null {
    if (index !== 0 || !proposedText) return null;

    const range = doc.createRange();
    range.setStart(ranges[index].node, ranges[index].startOffset);
    range.setEnd(ranges[index].node, ranges[index].endOffset);
    return this.insertPreviewMark(doc, range, proposedText);
  }

  /**
   * Inserts the proposed text after the last matched range.
   */
  private previewInsertAfterRange(
    doc: Document,
    ranges: HighlightRange[],
    index: number,
    proposedText: string | null,
  ): HTMLElement | null {
    if (index !== ranges.length - 1 || !proposedText) return null;

    const endPoint = doc.createRange();
    endPoint.setStart(ranges[index].node, ranges[index].endOffset);
    endPoint.setEnd(ranges[index].node, ranges[index].endOffset);
    return this.insertPreviewMark(doc, endPoint, proposedText);
  }

  /**
   * Creates the insert preview mark and places it at the given (collapsed) point.
   */
  private insertPreviewMark(doc: Document, point: Range, proposedText: string): HTMLElement {
    const insertMark = doc.createElement("mark");
    insertMark.className = "lda-highlight lda-highlight-preview lda-preview-insert";
    insertMark.textContent = proposedText;
    point.insertNode(insertMark);
    this.activePreviewElements.push(insertMark);
    return insertMark;
  }

  /**
   * Previews a suggestion by modifying the DOM inline.
   * For replace/rewrite_span operations, uses word-level diff with stacked rendering.
   */
  public previewSuggestion(blockId: string, suggestion: Suggestion): void {
    this.clearPreview();

    if (!suggestion.selector) {
      console.warn(`${LOG_PREFIX} Cannot preview suggestion without a selector.`);
      return;
    }

    const doc = this.getDocument();
    const ranges = this.resolveSuggestionRanges(doc, blockId, suggestion.selector);
    if (!ranges) return;

    const nodeToScrollTo = this.applySuggestionPreview(doc, ranges, suggestion);
    this.scrollToElement(nodeToScrollTo);
  }

  /**
   * Resolves the DOM ranges a suggestion's selector matches in its target block.
   * Returns null when the match or the ranges cannot be resolved.
   */
  private resolveSuggestionRanges(
    doc: Document,
    blockId: string,
    selector: TextQuoteSelector,
  ): HighlightRange[] | null {
    const matchData = this.findSuggestionMatch(doc, blockId, selector);
    if (!matchData) return null;

    const ranges = this.getHighlightRanges(
      matchData.textNodes,
      matchData.startOffset,
      matchData.endOffset,
    );
    if (ranges.length === 0) {
      console.warn(`${LOG_PREFIX} Could not map suggestion match back to DOM ranges.`);
      return null;
    }
    return ranges;
  }

  /**
   * Locates the suggestion text in the target block itself, falling back to
   * descendant blocks when the text lives in a child.
   */
  private findSuggestionMatch(
    doc: Document,
    blockId: string,
    selector: TextQuoteSelector,
  ): MatchInTextNodes | null {
    const blockEl = this.getBlockElement(blockId);
    if (!blockEl) return null;

    const containers = this.getTextContainers(blockEl);
    if (containers.length === 0) return null;

    const matchData = this.findMatchInContainers(doc, containers, selector);
    if (matchData) return matchData;

    const descendantMatch = this.findMatchInDescendants(doc, blockEl, selector);
    if (!descendantMatch) {
      console.warn(
        `${LOG_PREFIX} Could not find text match for suggestion preview in block or descendants.`,
      );
    }
    return descendantMatch;
  }

  /**
   * Applies the suggestion's preview: stacked word-level diff for
   * replace/rewrite_span, simple mark-based rendering otherwise.
   */
  private applySuggestionPreview(
    doc: Document,
    ranges: HighlightRange[],
    suggestion: Suggestion,
  ): HTMLElement | null {
    const { op, proposed_text } = suggestion;
    if ((op === "replace" || op === "rewrite_span") && proposed_text) {
      return this.applyReplacementPreview(doc, ranges, proposed_text);
    }
    return this.applySimplePreview(doc, ranges, op, proposed_text);
  }

  /**
   * Removes active previews and restores original text.
   */
  public clearPreview(): void {
    for (const el of this.activePreviewElements) {
      if (el.parentNode) this.removePreviewElement(el, el.parentNode);
    }
    this.activePreviewElements = [];
  }

  /**
   * Removes one preview element from the DOM according to its kind.
   */
  private removePreviewElement(el: HTMLElement, parent: Node): void {
    if (el.hasAttribute("data-lda-preview-wrapper")) {
      this.restoreWrapperOriginalText(el, parent);
    } else if (el.classList.contains("lda-preview-insert")) {
      // Purely inserted element — remove entirely
      parent.removeChild(el);
    } else {
      // Wrapped element (delete target) — unwrap it
      this.unwrapElement(el, parent);
    }
  }

  /**
   * Replaces a stacked word-diff wrapper with a single text node holding the
   * original text (common text + unified-removed parts).
   */
  private restoreWrapperOriginalText(el: HTMLElement, parent: Node): void {
    const originalText = this.reconstructOriginalText(el);
    const textNode = el.ownerDocument.createTextNode(originalText);
    parent.replaceChild(textNode, el);
  }

  /**
   * Rebuilds the original text represented by a preview wrapper's children.
   */
  private reconstructOriginalText(el: HTMLElement): string {
    let originalText = "";
    for (const child of Array.from(el.children)) {
      originalText += this.originalTextOfPart(child);
    }
    return originalText;
  }

  /**
   * Returns the original-text contribution of one preview wrapper child:
   * replacement containers contribute their removed words, purely added spans
   * contribute nothing, everything else (common or removed text) is original.
   */
  private originalTextOfPart(span: Element): string {
    if (span.classList.contains("unified-replacement")) {
      // The removed text is the original
      const removedSpan = span.querySelector(".unified-removed");
      return removedSpan?.textContent || "";
    }
    if (span.classList.contains("unified-added")) {
      // unified-added without replacement container: skip (was purely added)
      return "";
    }
    // Pure removal or common text: both hold original words
    return span.textContent || "";
  }

  /**
   * Unwraps an element, moving its children to its former position.
   */
  private unwrapElement(el: HTMLElement, parent: Node): void {
    while (el.firstChild) {
      parent.insertBefore(el.firstChild, el);
    }
    parent.removeChild(el);
  }
}

export const textHighlighter = new TextHighlighter();
