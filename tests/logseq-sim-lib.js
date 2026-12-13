import { h, render } from "https://esm.sh/preact@10.19.3";
import { useState, useEffect, useCallback } from "https://esm.sh/preact@10.19.3/hooks";
import { signal, computed, effect } from "https://esm.sh/@preact/signals@1.2.2";
import { html } from "https://esm.sh/htm@3.1.1/preact";

// --- State Management ---
const theme = signal("light");
const sourceText = signal("");
// Map of uuid -> block node
export const blockState = signal({});
export const selectedBlockUuid = signal(null);

// --- Context Menu State ---
const contextMenu = signal({ visible: false, x: 0, y: 0, blockUuid: null });
const contextMenuItems = signal([]);

export const registerContextMenuItem = (item) => {
  // avoid duplicates
  const exists = contextMenuItems.value.find((i) => i.label === item.label);
  if (!exists) {
    contextMenuItems.value = [...contextMenuItems.value, item];
  }
};

const hideContextMenu = () => {
  contextMenu.value = { ...contextMenu.value, visible: false };
};

// Global click listener to close context menu
if (typeof window !== "undefined") {
  window.addEventListener("click", () => {
    if (contextMenu.value.visible) hideContextMenu();
  });
}

effect(() => {
  document.documentElement.setAttribute("data-theme", theme.value);
});

const toggleTheme = () => {
  theme.value = theme.value === "dark" ? "light" : "dark";
};

// --- Parser Logic ---

// Helper to normalize kebab-case to camelCase
// e.g. logseq-doc-agent.merge -> logseqDocAgent.merge
// e.g. some-property -> someProperty
function normalizePropertyKey(key) {
  // Skip normalization for logseq-doc-agent keys as requested
  if (key.startsWith("logseq-doc-agent")) {
    return key;
  }

  // Split by dot (namespace)
  const parts = key.split(".");

  const camelize = (str) => {
    return str.replace(/-./g, (x) => x[1].toUpperCase());
  };

  return parts.map(camelize).join(".");
}

function parseProperties(lines) {
  const props = {};
  const rest = [];
  const propRegex = /^\s*([^:]+)::\s*(.+)$/;

  for (const line of lines) {
    const match = line.match(propRegex);
    if (match) {
      const rawKey = match[1].trim();
      const value = match[2].trim();
      const normalizedKey = normalizePropertyKey(rawKey);
      props[normalizedKey] = value;
    } else {
      rest.push(line);
    }
  }
  return { props, rest };
}

function generateUUID() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    var r = (Math.random() * 16) | 0,
      v = c == "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// Determine the hierarchy level of a block line from its indentation and bullet
function parseBlockLevel(indentStr, bullet) {
  if (bullet === "-") {
    // Dash is always indentation based
    return Math.floor(indentStr.length / 2);
  }
  // Star(s)
  if (indentStr.length === 0) {
    // No indent -> Standard Org Header (* is level 0, ** is level 1)
    return bullet.length - 1;
  }
  // Indented -> Treat as listed item
  return Math.floor(indentStr.length / 2);
}

// Create a block node with a temporary ID until properties are parsed, or final if no ID prop
function createBlockNode(content) {
  return {
    uuid: null,
    id: null,
    content: content,
    rawLines: [], // for properties
    children: [],
    properties: {},
    level: 1, // Will be set correctly after hierarchy
    collapsed: signal(false),
  };
}

// Maintain hierarchy strictly based on visual levelIdx
function attachBlockToStack(stack, roots, node, levelIdx) {
  while (stack.length > 0 && stack[stack.length - 1].levelIdx >= levelIdx) {
    stack.pop();
  }

  if (stack.length === 0) {
    // Top level block
    node.level = 1;
    roots.push(node);
  } else {
    // Child block
    const parent = stack[stack.length - 1].node;
    node.level = parent.level + 1;
    parent.children.push(node);
  }
  stack.push({ levelIdx, node });
}

// Continuation lines and properties belong to the innermost open block
function appendRawLine(stack, line) {
  if (stack.length > 0) {
    const lastNode = stack[stack.length - 1].node;
    lastNode.rawLines.push(line);
  }
}

// Collect one source line into the block hierarchy
function collectBlockLine(line, stack, roots) {
  // Combined regex for:
  // 1. Standard Org headers: * Header, ** Header (at start of line)
  // 2. Indented bullets:   * Item,   - Item
  const match = line.match(/^(\s*)(\*+|-)\s+(.*)/);

  if (match) {
    const levelIdx = parseBlockLevel(match[1], match[2]);
    attachBlockToStack(stack, roots, createBlockNode(match[3]), levelIdx);
  } else {
    appendRawLine(stack, line);
  }
}

// Post-process a block: Parse properties, Assign UUIDs, Populate State
function finalizeNode(node, newBlockState) {
  const { props, rest } = parseProperties(node.rawLines);
  node.properties = props;

  // Check for ID property, else generate
  node.uuid = node.properties.id || generateUUID();

  // Generate a random integer ID (Logseq style)
  if (!node.id) {
    node.id = Math.floor(Math.random() * 1000000) + 1;
  }

  // Add to state
  newBlockState[node.uuid] = node;

  if (rest.length > 0) {
    node.content += "\n" + rest.join("\n");
  }
  node.children.forEach((child) => finalizeNode(child, newBlockState));
}

function parseOrg(text) {
  const allLines = text.split("\n");
  if (allLines.length === 0) return { title: "", roots: [] };

  // Extract Title (First Line)
  const title = allLines[0].trim();
  const lines = allLines.slice(1);

  const roots = [];
  const stack = []; // { level, node }
  const newBlockState = {};

  lines.forEach((line) => {
    if (!line.trim()) return;
    collectBlockLine(line, stack, roots);
  });

  // Post-process: Parse properties, Assign UUIDs, Populate State
  roots.forEach((root) => finalizeNode(root, newBlockState));

  return { title, roots, blockMap: newBlockState };
}

const parsedData = computed(() => parseOrg(sourceText.value));
const blocks = computed(() => parsedData.value.roots);
const pageTitle = computed(() => parsedData.value.title);

// Update global block state whenever parsing finishes
effect(() => {
  blockState.value = parsedData.value.blockMap;
});

export const getBlocks = () => blocks.value;

// --- Components ---

function propertyDisplayValue(value, isLong, collapsed) {
  return isLong && collapsed ? value.substring(0, 20) + "..." : value;
}

const PropertyValue = ({ value, isLong, collapsed }) => html`
        <span class="block-properties-value">
            ${propertyDisplayValue(value, isLong, collapsed)}
            ${isLong ? html`<span style="opacity: 0.5; margin-left: 5px; font-size: 0.8em;">${collapsed ? "(more)" : "(less)"}</span>` : ""}
        </span>
    `;

const PropertyRow = ({ name, value }) => {
  const isLong = value && value.length > 20;
  const [collapsed, setCollapsed] = useState(isLong);

  const toggle = (e) => {
    if (isLong) {
      e.stopPropagation();
      setCollapsed(!collapsed);
    }
  };

  return html`
    <div class="block-properties-row" onClick=${toggle} style=${isLong ? "cursor: pointer;" : ""}>
        <span class="block-properties-name">${name}:</span>
        <${PropertyValue} value=${value} isLong=${isLong} collapsed=${collapsed} />
    </div>
    `;
};

const BlockProperties = ({ properties }) => {
  const entries = Object.entries(properties);
  if (entries.length === 0) return null;

  return html`
    <div class="block-properties">
        ${entries.map(
          ([key, value]) => html`
            <${PropertyRow} name=${key} value=${value} />
        `,
        )}
    </div>
`;
};

function pushSlice(parts, text, start, end) {
  if (start < end) {
    parts.push(text.substring(start, end));
  }
}

function matchToVNode(linkMatch, boldMatch) {
  if (linkMatch) {
    // Link
    return html`<a class="page-ref" href="#">${linkMatch.slice(2, -2)}</a>`;
  }
  // Bold
  return html`<strong>${boldMatch.slice(2, -2)}</strong>`;
}

const formatContent = (text) => {
  // Simple formatter for [[Links]] and **Bold**
  // Returns an array of strings and vnodes
  if (!text) return null;

  const parts = [];
  let lastLastIndex = 0;

  // Regex for [[Link]] or **Bold**
  const regex = /(\[\[.*?\]\])|(\*\*.*?\*\*)/g;
  let match;

  while ((match = regex.exec(text)) !== null) {
    pushSlice(parts, text, lastLastIndex, match.index);
    parts.push(matchToVNode(match[1], match[2]));

    lastLastIndex = regex.lastIndex;
  }

  pushSlice(parts, text, lastLastIndex, text.length);

  return parts;
};

// Force re-render when signals change
// effectively manually subscribing to signals in this component scope
// This is a bit hacky for functional components without the signal-preact babel plugin
// but `useCallback` or `useEffect` can be used.
// However, html`...` with preact-signals should auto-subscribe if we access .value inside text,
// but for attributes/classes/logic we often need explicit subscription or `useSignalEffect`.
// Let's use a local state to force update.
function useForceSignalUpdate(node) {
  const [, update] = useState(0);
  useEffect(() => {
    const disposeCollapsed = effect(() => {
      // Access value to subscribe
      const _ = node.collapsed.value;
      update((c) => c + 1);
    });
    const disposeSelected = effect(() => {
      const _ = selectedBlockUuid.value;
      update((c) => c + 1);
    });
    return () => {
      disposeCollapsed();
      disposeSelected();
    };
  }, [node]);
}

function blockClassName(isCollapsed, isSelected) {
  return `ls-block ${isCollapsed ? "is-collapsed" : ""} ${isSelected ? "selected" : ""}`;
}

function openContextMenu(e, uuid) {
  e.preventDefault();
  e.stopPropagation();
  selectedBlockUuid.value = uuid; // Context menu also selects
  contextMenu.value = {
    visible: true,
    x: e.clientX,
    y: e.clientY,
    blockUuid: uuid,
  };
}

// Icon for Arrow (Simple triangle >)
const ToggleArrow = ({ collapsed, onToggle }) => html`
    <div class="arrow" onClick=${onToggle}>
        <svg viewBox="0 0 20 20" style="transform: ${collapsed ? "rotate(90deg)" : "rotate(0deg)"}">
            <path d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" />
        </svg>
    </div>
`;

const BlockChildren = ({ nodes }) =>
  nodes.length > 0 &&
  html`
        <div class="block-children-container">
            ${nodes.map((child) => html`<${Block} node=${child} />`)}
        </div>
    `;

const Block = ({ node }) => {
  // Use global signal for state
  const isCollapsed = node.collapsed.value;
  const isSelected = selectedBlockUuid.value === node.uuid;
  useForceSignalUpdate(node);

  const toggle = (e) => {
    e.stopPropagation();
    if (node.children.length > 0) {
      node.collapsed.value = !node.collapsed.value;
    }
  };

  const selectBlock = (e) => {
    e.stopPropagation();
    selectedBlockUuid.value = node.uuid;
  };

  const onContextMenu = (e) => openContextMenu(e, node.uuid);

  return html`
    <div class="${blockClassName(isCollapsed, isSelected)}"
         id="ls-block-${node.uuid}"
         blockid="${node.uuid}"
         level="${node.level}"
         data-refs-self="${JSON.stringify(Object.keys(node.properties))}"
         onContextMenu=${onContextMenu}
         onClick=${selectBlock}>

        <div class="block-main-container">
            <div class="block-control-wrap">
                ${node.children.length > 0 && html`<${ToggleArrow} collapsed=${isCollapsed} onToggle=${toggle} />`}
                <div class="bullet-container" onClick=${toggle}>
                     <div class="bullet"></div>
                </div>
            </div>

            <div class="block-content-wrapper">
                <div class="block-content-inner">
                    ${formatContent(node.content)}
                </div>
                <${BlockProperties} properties=${node.properties} />
            </div>
        </div>

        <${BlockChildren} nodes=${node.children} />
    </div>
`;
};

const ContextMenu = () => {
  // Force re-render on signal change
  const [menu, setMenu] = useState(contextMenu.value);
  const [items, setItems] = useState(contextMenuItems.value);

  // Subscribe to signals
  useEffect(() => {
    const disposeMenu = effect(() => setMenu(contextMenu.value));
    const disposeItems = effect(() => setItems(contextMenuItems.value));
    return () => {
      disposeMenu();
      disposeItems();
    };
  }, []);

  if (!menu.visible) return null;

  const handleItemClick = (e, callback) => {
    e.stopPropagation();
    callback({ uuid: menu.blockUuid });
    hideContextMenu();
  };

  return html`
        <div class="context-menu" style="top: ${menu.y}px; left: ${menu.x}px;">
            ${items.length === 0 ? html`<div class="context-menu-empty">No items</div>` : ""}
            ${items.map(
              (item) => html`
                <div class="context-menu-item" onClick=${(e) => handleItemClick(e, item.callback)}>
                    ${item.label}
                </div>
            `,
            )}
        </div>
    `;
};

const ThemeSwitcher = () => {
  // We can just read the value, App re-renders when theme changes because App subscribes to it.
  // Or we can subscribe locally too if we want independent re-renders.
  // For simplicity, let's just use the global signal value, relying on App's re-render or click handler.
  // Actually, to be safe, let's subscribe.
  const [currentTheme, setCurrentTheme] = useState(theme.value);
  useEffect(() => effect(() => setCurrentTheme(theme.value)), []);

  return html`
    <button class="theme-switcher" onClick=${toggleTheme}>
        ${currentTheme === "dark" ? "☀️ Light" : "🌙 Dark"}
    </button>
    `;
};

// --- Keyboard Navigation ---

function isEditableTarget(target) {
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA";
}

// Build linear list of visible blocks
function collectVisibleBlocks(nodes, visible = []) {
  for (const node of nodes) {
    visible.push(node);
    if (!node.collapsed.value && node.children) {
      collectVisibleBlocks(node.children, visible);
    }
  }
  return visible;
}

function nextVisibleIndex(key, idx, length) {
  if (key === "ArrowDown") {
    return idx === -1 ? 0 : Math.min(length - 1, idx + 1);
  }
  return idx === -1 ? length - 1 : Math.max(0, idx - 1);
}

function scrollBlockIntoView(uuid) {
  setTimeout(() => {
    const el = document.getElementById("ls-block-" + uuid);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  }, 0);
}

function moveBlockSelection(e) {
  e.preventDefault();
  const visible = collectVisibleBlocks(blocks.value);
  if (visible.length === 0) return;

  const currUuid = selectedBlockUuid.value;
  const idx = visible.findIndex((n) => n.uuid === currUuid);
  const newIdx = nextVisibleIndex(e.key, idx, visible.length);

  selectedBlockUuid.value = visible[newIdx].uuid;

  // Scroll into view
  scrollBlockIntoView(visible[newIdx].uuid);
}

function hasCommandModifier(e) {
  return e.ctrlKey || e.altKey || e.metaKey;
}

// Simulate command trigger
// Note: window.logseq might be the mock object
function logseqAppCommandTrigger() {
  const app = window.logseq ? window.logseq.App : null;
  return app ? app._triggerCommand : null;
}

function triggerFocusMergeCommand(e) {
  if (hasCommandModifier(e)) return;
  const triggerCommand = logseqAppCommandTrigger();
  if (triggerCommand) {
    e.preventDefault();
    triggerCommand("focus-merge-controls");
  }
}

function isArrowKey(e) {
  return e.key === "ArrowDown" || e.key === "ArrowUp";
}

function handleSimKeyDown(e) {
  // Only handle if not editing or in input
  if (isEditableTarget(e.target)) return;

  if (isArrowKey(e)) {
    moveBlockSelection(e);
  } else if (e.key === "m") {
    // Check if not typing (modifiers and input check already done above)
    triggerFocusMergeCommand(e);
  }
}

// Subscribe the component to global sim signals (avoids Preact instance mismatch
// issues with automatic signal tracking)
function useSimSignals() {
  const [currentBlocks, setCurrentBlocks] = useState(blocks.value);

  // Subscribe to theme to re-render button text
  const [currentTheme, setCurrentTheme] = useState(theme.value);

  const [currentTitle, setCurrentTitle] = useState(pageTitle.value);

  useEffect(() => {
    const disposeBlocks = effect(() => setCurrentBlocks(blocks.value));
    const disposeTheme = effect(() => setCurrentTheme(theme.value));
    const disposeTitle = effect(() => setCurrentTitle(pageTitle.value));
    return () => {
      disposeBlocks();
      disposeTheme();
      disposeTitle();
    };
  }, []);

  return { currentBlocks, currentTheme, currentTitle };
}

// Resizing Logic
function createSidebarResizeHandler(setSidebarWidth, sidebarWidth) {
  return (mouseDownEvent) => {
    mouseDownEvent.preventDefault();
    const startX = mouseDownEvent.clientX;
    const startWidth = sidebarWidth;

    const doDrag = (mouseMoveEvent) => {
      // Calculate new width: startWidth + (startX - currentX) because we are dragging the LEFT edge
      const newWidth = startWidth + (startX - mouseMoveEvent.clientX);
      if (newWidth > 200 && newWidth < 800) {
        setSidebarWidth(newWidth);
      }
    };

    const stopDrag = () => {
      window.removeEventListener("mousemove", doDrag);
      window.removeEventListener("mouseup", stopDrag);
    };

    window.addEventListener("mousemove", doDrag);
    window.addEventListener("mouseup", stopDrag);
  };
}

const SimHeader = ({ isSidebarOpen, toggleSidebar }) => html`
    <div class="sim-header" style="display: flex; justify-content: space-between; align-items: center; padding: 10px; border-bottom: 1px solid var(--border-color, #ccc); height: 50px; flex-shrink: 0; box-sizing: border-box;">
        <div class="header-left">
            <${ThemeSwitcher} />
        </div>
        <div style="display: flex; gap: 10px; align-items: center;">
            <div id="sim-pagebar" style="display: flex; gap: 10px; align-items: center;">
                <!-- Icons injected here -->
            </div>
            <div id="sim-toolbar" style="display: flex; gap: 10px; align-items: center;"></div>
            <div class="header-right" style="margin-left: 10px;">
                <button onClick=${toggleSidebar} title="Toggle Right Sidebar">
                    ${isSidebarOpen ? "Sidebar >>" : "<< Sidebar"}
                </button>
            </div>
        </div>
    </div>
`;

const PageArea = ({ currentTitle, currentBlocks, isEditorVisible, toggleEditor }) => html`
    <div class="page" style="width: 100%; max-width: 900px; height: 100%; overflow-y: auto; padding: 20px; padding-right: 170px; box-sizing: border-box; position: relative;" tabindex="0" id="main-content">
        <h1 class="page-title" style="margin-bottom: 2rem;">${currentTitle}</h1>

        <div id="editor-toggle" onClick=${toggleEditor}>
            ${isEditorVisible ? "Hide Source" : "Edit Source"}
        </div>
        ${
          isEditorVisible &&
          html`
            <textarea id="source-input"
                      style="display:block"
                      value=${sourceText}
                      onInput=${(e) => (sourceText.value = e.target.value)}></textarea>
        `
        }

        <div style="margin-top: 20px;">
            ${currentBlocks.map((root) => html`<${Block} node=${root} />`)}
        </div>
    </div>
`;

const RightSidebar = ({ isSidebarOpen, sidebarWidth, startResizing }) => html`
    <div id="right-sidebar-container" style="width: ${sidebarWidth}px; min-width: 200px; height: 100%; border-left: 1px solid var(--ls-border-color); background: var(--ls-secondary-background-color, #f5f5f5); display: ${isSidebarOpen ? "flex" : "none"}; flex-direction: column; z-index: 50; flex-shrink: 0; position: relative;">
        <!-- Resize Handle -->
        <div
            onMouseDown=${startResizing}
            style="position: absolute; left: -6px; top: 0; bottom: 0; width: 12px; cursor: col-resize; z-index: 1000; background: transparent;"
            title="Drag to resize">
        </div>

        <div class="cp__right-sidebar-scrollable" style="flex: 1; overflow-y: auto;">
             <div class="sidebar-item-list flex-1 scrollbar-spacing px-2" style="padding: 10px;">
                <!-- Sidebar content injected here -->
                <div style="padding: 10px; opacity: 0.5; text-align: center; color: var(--ls-secondary-text-color);">Right Sidebar Area</div>
             </div>
        </div>
    </div>
`;

const App = () => {
  // Local state for UI toggles (more robust than global signals here)
  const [isEditorVisible, setEditorVisible] = useState(false);

  const { currentBlocks, currentTitle } = useSimSignals();

  // Right Sidebar State
  const [isSidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(400); // Default width

  // Resizing Logic
  const startResizing = useCallback(
    createSidebarResizeHandler(setSidebarWidth, sidebarWidth),
    [sidebarWidth],
  );

  // Keyboard Navigation
  useEffect(() => {
    window.addEventListener("keydown", handleSimKeyDown);
    return () => window.removeEventListener("keydown", handleSimKeyDown);
  }, []);

  // Listen for external sidebar trigger (Simulation API)
  useEffect(() => {
    const handleOpenSidebar = () => setSidebarOpen(true);
    window.addEventListener("logseq:open-sidebar", handleOpenSidebar);
    return () => window.removeEventListener("logseq:open-sidebar", handleOpenSidebar);
  }, []);

  return html`
    <div style="width: 100%; height: 100vh; display: flex; flex-direction: column; overflow: hidden; background: var(--ls-bg-color);">
        <!-- Header -->
        <${SimHeader} isSidebarOpen=${isSidebarOpen} toggleSidebar=${() => setSidebarOpen(!isSidebarOpen)} />

        <!-- Workspace (Main + Sidebar) -->
        <div class="workspace-row" style="flex: 1; display: flex; width: 100%; overflow: hidden; position: relative;">
             <!-- Center App Layout -->
             <div class="app-layout" style="flex: 1; display: flex; justify-content: center; overflow: hidden; position: relative;">
                  <${PageArea} currentTitle=${currentTitle} currentBlocks=${currentBlocks} isEditorVisible=${isEditorVisible} toggleEditor=${() => setEditorVisible(!isEditorVisible)} />
             </div>

             <${RightSidebar} isSidebarOpen=${isSidebarOpen} sidebarWidth=${sidebarWidth} startResizing=${startResizing} />
        </div>
        <${ContextMenu} />
    </div>
    `;
};

export function mountApp(elementId, initialContent) {
  const el = document.getElementById(elementId);
  if (!el) return;

  // Clear existing content (e.g., "Loading...")
  el.innerHTML = "";

  if (initialContent) {
    sourceText.value = initialContent;
  }
  render(html`<${App} />`, el);
}
