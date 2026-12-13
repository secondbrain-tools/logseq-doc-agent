<script lang="ts">
  import { onMount, untrack } from "svelte";
  import MergeControls from "./MergeControls.svelte";
  import {
    calculateDiffLines,
    generateContentFromDiff,
    type DiffLine,
    type PartDecisions,
  } from "./diff-utils";
  import {
    applyBlockLineClick,
    collectSelectedPartIds,
    decisionForSelectionAction,
    eventSelectionRanges,
    isInsideViewer,
    lineMarker,
    resolveSelectionElement,
    selectionRanges,
    toolbarPositionFor,
    type SelectionAction,
  } from "./inline-diff-util";

type UnifiedPart = NonNullable<DiffLine["unifiedParts"]>[number];

let {
  originalContent = "",
  modifiedContent = "",
  canToggle = false,
  isExpanded = true,
  onToggle = (recursive: boolean) => {},
  mode = "lines",
  onContentChange,
  standalone = false,
}: {
  originalContent?: string;
  modifiedContent?: string;
  canToggle?: boolean;
  isExpanded?: boolean;
  onToggle?: (recursive: boolean) => void;
  mode?: "lines" | "words";
  onContentChange?: (newContent: string) => void;
  standalone?: boolean;
} = $props();

let diffLines: DiffLine[] = $state([]);

// State for Unified Mode Decisions
// Key: part.id ("lineIndex-partIndex")
// Value: "accept" (keep new/add) | "revert" (keep old/remove)
let partDecisions = $state<PartDecisions>({});

// Selection State
let selectionToolbar = $state<{
  visible: boolean;
  x: number;
  y: number;
  selectedIds: string[]; // List of part IDs in the selection
}>({
  visible: false,
  x: 0,
  y: 0,
  selectedIds: [],
});

let viewerRef: HTMLElement;

function calculateDiff() {
  const currentDecisions = untrack(() => partDecisions);
  const result = calculateDiffLines(originalContent, modifiedContent, mode, currentDecisions);
  diffLines = result.diffLines;

  partDecisions = result.newDecisions;
}

// Effect to regenerate content when decisions change
$effect(() => {
  // Trigger on partDecisions change
  if (onContentChange && mode === "words") {
    generateFinalContent();
  }
});

let lastEmittedContent = $state("");

function generateFinalContent() {
  const content = generateContentFromDiff(diffLines, partDecisions);

  const normalizedContent = content.replace(/\n$/, "");
  const normalizedLast = lastEmittedContent.replace(/\n$/, "");

  if (onContentChange && normalizedContent !== normalizedLast) {
    lastEmittedContent = content;
    onContentChange(content);
  }
}

// Helper to find part type by ID
function findPartType(id: string): string | null {
  for (const line of diffLines) {
    if (line.id === id) return line.type;
    const part = line.unifiedParts?.find((p) => p.id === id);
    if (part) return part.type;
  }
  return null;
}

function handleSelectionAction(action: SelectionAction) {
  const { selectedIds } = selectionToolbar;
  if (selectedIds.length === 0) {
    return;
  }

  // Apply decision to all selected parts
  const newDecisions = { ...partDecisions };
  for (const id of selectedIds) {
    const type = findPartType(id);
    if (!type) continue;
    const decision = decisionForSelectionAction(action, type);
    if (decision) newDecisions[id] = decision;
  }
  partDecisions = newDecisions;

  // Hide toolbar
  selectionToolbar.visible = false;
  selectionToolbar.selectedIds = [];

  // Clear browser selection to give visual feedback that action is done
  const sel = window.getSelection();
  if (sel) sel.removeAllRanges();
}

function handlePartClick(e: MouseEvent, partId: string) {
  // If the user is selecting text (range not collapsed), ignore click (it's a selection end)
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed) {
    return;
  }

  e.stopPropagation();

  const currentDecision = partDecisions[partId];
  const nextDecision = currentDecision === "revert" ? "accept" : "revert";

  // Update
  const newDecisions = { ...partDecisions };
  newDecisions[partId] = nextDecision;
  partDecisions = newDecisions;
}

function handleBlockLineClick(e: MouseEvent, lineId: string, blockId: string, role: "new" | "old") {
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed) return;
  e.stopPropagation();

  partDecisions = applyBlockLineClick(
    partDecisions,
    diffLines,
    e.ctrlKey || e.metaKey,
    lineId,
    blockId,
    role,
  );
}

function updateSelectionToolbar(providedRanges?: Range[]) {
  if (mode !== "words") return;

  const ranges = providedRanges || selectionRanges(window.getSelection());
  if (ranges.length === 0) {
    selectionToolbar.visible = false;
    return;
  }

  const range = ranges[0];
  const element = resolveSelectionElement(range);

  // Ensure the selection is inside THIS viewer instance
  if (!isInsideViewer(element, viewerRef)) {
    selectionToolbar.visible = false;
    return;
  }

  const selectedIds = collectSelectedPartIds(range, element);
  if (selectedIds.length === 0) {
    selectionToolbar.visible = false;
    return;
  }

  const { x, y } = toolbarPositionFor(range.getBoundingClientRect());
  selectionToolbar = { visible: true, x, y, selectedIds };
}

function handleSelectionChange() {
  // Debounce slightly
  setTimeout(() => updateSelectionToolbar(), 10);
}

function getDecisionClass(partId: string | undefined, type: string): string {
  if (!partId) return "";
  const decision = partDecisions[partId];
  if (!decision) return "";

  if (decision === "revert") {
    return "reverted";
  }
  return "accepted";
}

/**
 * For block lines: determine if this line is "active" (chosen) or "inactive" (not chosen).
 */
function getBlockLineClass(lineId: string, role: "new" | "old"): string {
  const decision = partDecisions[lineId] || "accept";
  if (role === "new") {
    return decision === "accept" ? "pair-active" : "pair-inactive";
  } else {
    return decision === "revert" ? "pair-active" : "pair-inactive";
  }
}

$effect(() => {
  const _ = originalContent + modifiedContent;
  calculateDiff();
});

onMount(() => {
  calculateDiff();
  document.addEventListener("selectionchange", handleSelectionChange);

  return () => {
    document.removeEventListener("selectionchange", handleSelectionChange);
  };
});

function manualClick(node: HTMLElement, fn: (recursive: boolean) => void) {
  const handler = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    fn(e.shiftKey);
  };
  node.addEventListener("click", handler);
  return {
    destroy() {
      node.removeEventListener("click", handler);
    },
  };
}

// Action to handle clicks on unified parts in Logseq environment
// where Svelte's onclick might fail in nested loops.
function unifiedPartClickAction(node: HTMLElement, fn: (e: MouseEvent) => void) {
  const handler = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    fn(e);
  };
  node.addEventListener("click", handler);
  return {
    update(newFn: (e: MouseEvent) => void) {
      fn = newFn;
    },
    destroy() {
      node.removeEventListener("click", handler);
    },
  };
}

function selectionTriggerAction(node: HTMLElement) {
  const handleSelectionEvent = (e: MouseEvent | KeyboardEvent) => {
    // Use the window context of the event, which is where the DOM/Selection lives!
    // This is critical for Logseq plugins where JS runs in iframe but DOM might be in main window.
    // Pass ranges directly to avoid race condition where selection is cleared
    updateSelectionToolbar(eventSelectionRanges(e.view || window));
  };

  // Use capture=true to catch event before bubbling handlers might clear selection
  node.addEventListener("mouseup", handleSelectionEvent, true);
  node.addEventListener("keyup", handleSelectionEvent, true);

  return {
    destroy() {
      node.removeEventListener("mouseup", handleSelectionEvent, true);
      node.removeEventListener("keyup", handleSelectionEvent, true);
    },
  };
}

function portal(node: HTMLElement) {
  // Logseq context: Mount to the document where the viewer lives (Main Window),
  // not the plugin iframe document.
  const targetBody = viewerRef?.ownerDocument?.body || document.body;

  targetBody.appendChild(node);
  return {
    destroy() {
      if (node.parentElement === targetBody) {
        targetBody.removeChild(node);
      }
    },
  };
}
</script>

{#snippet toolbar()}
  <div
    use:portal
    class="selection-toolbar"
    style="top: {selectionToolbar.y}px; left: {selectionToolbar.x}px; position: fixed; z-index: 2147483647;"
    role="toolbar"
    tabindex="-1"
    use:manualClick={(recursive) => {
      /* no-op, just for stop prop handled in action */
    }}
  >
    <MergeControls
      mode="selection"
      onAccept={() => handleSelectionAction("accept")}
      onRevert={() => handleSelectionAction("revert")}
    />
  </div>
{/snippet}

{#snippet gutter(line: DiffLine, i: number)}
  <div class="gutter">
    {#if i === 0 && canToggle}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="toggle-btn" use:manualClick={onToggle} role="button" tabindex="0">
        {isExpanded ? "▼" : "▶"}
      </div>
    {/if}
    <span class="line-num">{line.originalLineNumber || ""}</span>
  </div>
{/snippet}

{#snippet unifiedPartButton(part: UnifiedPart)}
  {@const isReverted = getDecisionClass(part.id, part.type) === "reverted"}
  <span
    role="button"
    tabindex="0"
    class="unified-diff-btn unified-{part.type} {getDecisionClass(part.id, part.type)}"
    data-part-id={part.id}
    title={isReverted ? "Reverted (Click to Accept)" : "Accepted (Click to Revert)"}
    use:unifiedPartClickAction={(e) => handlePartClick(e, part.id!)}
  >
    {#if part.type === "replacement"}
      <span class="unified-added">{part.addedText}</span>
      <span class="unified-removed">{part.removedText}</span>
    {:else}
      {part.text}
    {/if}
  </span>
{/snippet}

{#snippet unifiedPartsText(parts: UnifiedPart[])}
  {#each parts as part}
    {#if part.type === "replacement" || part.type === "added" || part.type === "removed"}
      {@render unifiedPartButton(part)}
    {:else}
      <span>{part.text}</span>
    {/if}
  {/each}
{/snippet}

{#snippet blockLineButton(line: DiffLine)}
  {@const titleMsg =
    line.blockRole === "new"
      ? "Click to keep this (new) line. Ctrl+click for single line."
      : "Click to keep this (old) line. Ctrl+click for single line."}
  <span
    role="button"
    tabindex="0"
    class="unified-diff-btn unified-{line.type} {getBlockLineClass(line.id!, line.blockRole!)}"
    data-part-id={line.id}
    title={titleMsg}
    use:unifiedPartClickAction={(e) =>
      handleBlockLineClick(e, line.id!, line.blockId!, line.blockRole!)}
  >
    {line.content}
  </span>
{/snippet}

{#snippet decidedLineButton(line: DiffLine)}
  {@const isReverted = getDecisionClass(line.id, line.type) === "reverted"}
  <span
    role="button"
    tabindex="0"
    class="unified-diff-btn unified-{line.type} {getDecisionClass(line.id, line.type)}"
    data-part-id={line.id}
    title={isReverted ? "Reverted (Click to Accept)" : "Accepted (Click to Revert)"}
    use:unifiedPartClickAction={(e) => handlePartClick(e, line.id!)}
  >
    {line.content}
  </span>
{/snippet}

{#snippet plainLineText(line: DiffLine)}
  {#if line.intraLineParts && line.intraLineParts.length > 0}
    {#each line.intraLineParts as part}
      <span class="intra-{part.type}">{part.text}</span>
    {/each}
  {:else if line.blockRole && line.id && line.blockId}
    {@render blockLineButton(line)}
  {:else if line.id}
    {@render decidedLineButton(line)}
  {:else}
    {line.content}
  {/if}
{/snippet}

{#snippet lineText(line: DiffLine)}
  {#if line.type === "modified-unified" && line.unifiedParts}
    {@render unifiedPartsText(line.unifiedParts)}
  {:else}
    {@render plainLineText(line)}
  {/if}
{/snippet}

{#snippet diffLine(line: DiffLine, i: number)}
  <div class="diff-line type-{line.type}">
    {@render gutter(line, i)}
    <div class="line-content">
      <span class="marker">
        {lineMarker(line.type)}
      </span>
      <span class="text">
        {@render lineText(line)}
      </span>
    </div>
  </div>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={viewerRef}
  class="diff-viewer {mode} {standalone ? 'standalone' : ''}"
  draggable="false"
  ondragstart={(e) => e.preventDefault()}
  use:selectionTriggerAction
>
  {#if selectionToolbar.visible}
    {@render toolbar()}
  {/if}
  <div class="diff-body">
    {#each isExpanded ? diffLines : diffLines.slice(0, 1) as line, i}
      {@render diffLine(line, i)}
    {/each}
  </div>
</div>
