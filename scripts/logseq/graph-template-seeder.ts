import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { _electron as electron, type Page } from "@playwright/test";
import { type ParsedBlock, parseSubtree } from "../../src/infra/ai/tools/subtree-parser";
import { ensureGraphOpen } from "./graph-bootstrap";

interface TemplatePage {
  name: string;
  tree: ParsedBlock;
}

async function collectEntryMarkdownFiles(rootDir: string, entry: Dirent): Promise<string[]> {
  const entryPath = path.join(rootDir, entry.name);
  if (entry.isDirectory()) {
    return collectMarkdownFiles(entryPath);
  }
  if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
    return [entryPath];
  }
  return [];
}

async function collectMarkdownFiles(rootDir: string): Promise<string[]> {
  const entries = await fs.readdir(rootDir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    files.push(...(await collectEntryMarkdownFiles(rootDir, entry)));
  }

  return files.sort((a, b) => a.localeCompare(b));
}

function derivePageName(templatePagesDir: string, markdownPath: string): string {
  const relativePath = path.relative(templatePagesDir, markdownPath);
  return relativePath.replaceAll(path.sep, "/").replace(/___/g, "/").replace(/\.md$/i, "");
}

async function readTemplatePages(templatePagesDir: string): Promise<TemplatePage[]> {
  const files = await collectMarkdownFiles(templatePagesDir);
  const pages: TemplatePage[] = [];

  for (const filePath of files) {
    const content = await fs.readFile(filePath, "utf8");
    pages.push({
      name: derivePageName(templatePagesDir, filePath),
      tree: parseSubtree(content),
    });
  }

  return pages;
}

interface LogseqApiProbe {
  ready: boolean;
  topWindowHasLogseq: boolean;
  topWindowHasEditor: boolean;
  iframes: Array<{
    id: string;
    src: string;
    hasLogseq: boolean;
    hasEditor: boolean;
  }>;
}

async function probeLogseqApi(window: Page): Promise<LogseqApiProbe> {
  return window.evaluate(() => {
    function probeIframeApi(iframe: HTMLIFrameElement): { Editor?: unknown } | undefined {
      try {
        return (iframe.contentWindow as { logseq?: { Editor?: unknown } } | null)?.logseq;
      } catch {
        // Ignore inaccessible iframes.
        return undefined;
      }
    }

    function probeIframeFlags(iframe: HTMLIFrameElement): {
      hasLogseq: boolean;
      hasEditor: boolean;
    } {
      const api = probeIframeApi(iframe);
      return {
        hasLogseq: Boolean(api),
        hasEditor: Boolean(api && api.Editor),
      };
    }

    function probeIframe(iframe: HTMLIFrameElement): {
      id: string;
      src: string;
      hasLogseq: boolean;
      hasEditor: boolean;
    } {
      return {
        id: iframe.id || "",
        src: iframe.getAttribute("src") || "",
        ...probeIframeFlags(iframe),
      };
    }

    const topWindow = window as any;
    const iframes = Array.from(document.querySelectorAll("iframe")).map(probeIframe);

    return {
      ready: iframes.some((iframe) => iframe.hasEditor),
      topWindowHasLogseq: Boolean(topWindow.logseq),
      topWindowHasEditor: Boolean(topWindow.logseq?.Editor),
      iframes,
    };
  });
}

async function waitForLogseqFrame(window: Page): Promise<void> {
  let lastProbe: LogseqApiProbe | null = null;

  for (let attempt = 0; attempt < 60; attempt += 1) {
    lastProbe = await probeLogseqApi(window);
    if (lastProbe.ready) {
      return;
    }

    await window.waitForTimeout(1000);
  }

  throw new Error(
    `No plugin iframe with a Logseq API was found. Last probe: ${JSON.stringify(lastProbe)}`,
  );
}

async function waitForLogseqApiReady(window: Page): Promise<void> {
  await waitForLogseqFrame(window);

  let lastError = "unknown";
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const probePageName = `__lda_api_probe__${Date.now()}_${attempt}`;

    try {
      await invokeLogseq(window, "createPage", {
        name: probePageName,
      });
      await invokeLogseq(window, "deletePage", {
        name: probePageName,
      });
      return;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      await window.waitForTimeout(1000);
    }
  }

  throw new Error(
    `Plugin iframe was found, but the Logseq Editor API never became ready. Last error: ${lastError}`,
  );
}

interface LogseqEditorApi {
  Editor: {
    getPage(name: unknown): unknown;
    getPageBlocksTree(name: unknown): unknown;
    deletePage(name: unknown): unknown;
    createPage(
      name: unknown,
      properties: Record<string, never>,
      options: { createFirstBlock: boolean; redirect: boolean },
    ): unknown;
    appendBlockInPage(name: unknown, content: unknown): unknown;
    removeBlock(uuid: unknown): unknown;
    removeBlockProperty(uuid: unknown, key: unknown): unknown;
    insertBlock(parentUuid: unknown, content: unknown, options: unknown): unknown;
  };
}

async function invokeLogseq<T>(
  window: Page,
  action: string,
  args: Record<string, unknown>,
): Promise<T> {
  return (await window.evaluate(
    async ({ action, args }: { action: string; args: Record<string, unknown> }) => {
      function findPluginIframeCandidates(): HTMLIFrameElement[] {
        return Array.from(document.querySelectorAll("iframe")).filter((iframe) => {
          try {
            return Boolean(
              (iframe.contentWindow as { logseq?: LogseqEditorApi } | null)?.logseq?.Editor,
            );
          } catch {
            return false;
          }
        });
      }

      function choosePreferredIframe(candidates: HTMLIFrameElement[]): HTMLIFrameElement {
        return (
          candidates.find((iframe) => iframe.id.includes("logseq-doc-agent")) ||
          candidates.find((iframe) =>
            (iframe.getAttribute("src") || "").includes("dist/index.html"),
          ) ||
          candidates[0]
        );
      }

      function iframeLogseqApi(
        preferredIframe: HTMLIFrameElement | undefined,
      ): LogseqEditorApi | undefined {
        return (preferredIframe?.contentWindow as { logseq?: LogseqEditorApi } | null)?.logseq;
      }

      function resolveLogseqApi(
        topWindow: { logseq?: LogseqEditorApi },
        preferredIframe: HTMLIFrameElement | undefined,
      ): LogseqEditorApi | undefined {
        if (topWindow.logseq?.Editor) {
          return topWindow.logseq;
        }
        return iframeLogseqApi(preferredIframe);
      }

      function formatLogseqError(error: unknown): string {
        return error instanceof Error
          ? error.message
          : typeof error === "object" && error !== null
            ? JSON.stringify(error)
            : String(error);
      }

      const handlers: Record<
        string,
        (api: LogseqEditorApi, actionArgs: Record<string, unknown>) => unknown
      > = {
        getPage: (api, actionArgs) => api.Editor.getPage(actionArgs.name),
        getPageBlocksTree: (api, actionArgs) => api.Editor.getPageBlocksTree(actionArgs.name),
        deletePage: (api, actionArgs) => api.Editor.deletePage(actionArgs.name),
        createPage: (api, actionArgs) =>
          api.Editor.createPage(actionArgs.name, {}, { createFirstBlock: false, redirect: false }),
        appendBlockInPage: (api, actionArgs) =>
          api.Editor.appendBlockInPage(actionArgs.name, actionArgs.content),
        deleteBlock: (api, actionArgs) => api.Editor.removeBlock(actionArgs.uuid),
        removeBlockProperty: (api, actionArgs) =>
          api.Editor.removeBlockProperty(actionArgs.uuid, actionArgs.key),
        insertBlock: (api, actionArgs) =>
          api.Editor.insertBlock(actionArgs.parentUuid, actionArgs.content, actionArgs.options),
      };

      function dispatchLogseqAction(logseqApi: LogseqEditorApi): unknown {
        const handler = handlers[action];
        if (!handler) {
          throw new Error(`Unsupported Logseq action: ${action}`);
        }
        return handler(logseqApi, args);
      }

      try {
        // The Logseq API is injected by the app onto the host window at runtime.
        const topWindow = window as { logseq?: LogseqEditorApi };
        const preferredIframe = choosePreferredIframe(findPluginIframeCandidates());
        const logseqApi = resolveLogseqApi(topWindow, preferredIframe);

        if (!logseqApi?.Editor) {
          throw new Error("No Logseq Editor API was available in the page or plugin iframe.");
        }

        return await dispatchLogseqAction(logseqApi);
      } catch (error) {
        throw new Error(`Logseq action '${action}' failed: ${formatLogseqError(error)}`);
      }
    },
    { action, args },
  )) as T;
}

function isUuidRecord(block: unknown): block is { uuid: unknown } {
  return typeof block === "object" && block !== null && "uuid" in block;
}

function uuidOf(block: unknown): string | undefined {
  if (!isUuidRecord(block)) {
    return undefined;
  }
  if (typeof block.uuid === "string") {
    return block.uuid;
  }
  return undefined;
}

async function insertChildBlock(
  window: Page,
  parentUuid: string,
  child: ParsedBlock,
  isFirst: boolean,
): Promise<string | undefined> {
  const childBlock = await invokeLogseq<unknown>(window, "insertBlock", {
    parentUuid,
    content: child.content,
    options: isFirst
      ? { sibling: false, properties: child.properties }
      : { sibling: true, before: false, properties: child.properties },
  });

  const childUuid = uuidOf(childBlock);
  if (childUuid && child.children.length > 0) {
    await insertChildren(window, childUuid, child.children);
  }
  return childUuid;
}

async function insertChildren(
  window: Page,
  parentUuid: string,
  children: ParsedBlock[],
): Promise<void> {
  let lastUuid = parentUuid;
  let isFirst = true;

  for (const child of children || []) {
    const childUuid = await insertChildBlock(window, lastUuid, child, isFirst);

    if (childUuid) {
      lastUuid = childUuid;
      isFirst = false;
    }
  }
}

function isTrashedPage(page: Record<string, unknown> | null | undefined) {
  return Boolean(page?.[":logseq.property/deleted-at"]);
}

async function clearRecycleBinProperties(window: Page, uuid: string): Promise<void> {
  for (const key of ["deleted-at", "recycle/original-page"]) {
    try {
      await invokeLogseq(window, "removeBlockProperty", {
        uuid,
        key,
      });
    } catch {
      // Best effort only.
    }
  }
}

async function restorePageIfNeeded(window: Page, pageName: string) {
  const page = await invokeLogseq<Record<string, unknown> | null>(window, "getPage", {
    name: pageName,
  });

  if (!page || !isTrashedPage(page) || typeof page.uuid !== "string") {
    return page;
  }

  await clearRecycleBinProperties(window, page.uuid);

  await window.waitForTimeout(250);
  return await invokeLogseq<Record<string, unknown> | null>(window, "getPage", {
    name: pageName,
  });
}

async function deletePageBlocksReversed(
  window: Page,
  blocks: Array<{ uuid?: string }>,
): Promise<void> {
  for (const block of [...(blocks || [])].reverse()) {
    if (block.uuid) {
      await invokeLogseq(window, "deleteBlock", {
        uuid: block.uuid,
      });
    }
  }
}

async function clearPageBlocks(window: Page, pageName: string) {
  const blocks = await invokeLogseq<Array<{ uuid?: string }>>(window, "getPageBlocksTree", {
    name: pageName,
  });
  await deletePageBlocksReversed(window, blocks);
}

async function fetchExistingPage(
  window: Page,
  pageName: string,
): Promise<Record<string, unknown> | null> {
  try {
    return await restorePageIfNeeded(window, pageName);
  } catch {
    // Ignore missing pages.
    return null;
  }
}

async function prepareTemplatePage(window: Page, page: TemplatePage): Promise<void> {
  const existing = await fetchExistingPage(window, page.name);

  if (existing && isTrashedPage(existing)) {
    throw new Error(
      `Template page '${page.name}' exists in the recycle bin and could not be restored safely.`,
    );
  }

  if (existing) {
    await clearPageBlocks(window, page.name);
  } else {
    await invokeLogseq(window, "createPage", { name: page.name });
  }
}

async function appendPageBlock(window: Page, pageName: string, block: ParsedBlock): Promise<void> {
  const appended = await invokeLogseq<unknown>(window, "appendBlockInPage", {
    name: pageName,
    content: block.content,
  });

  const blockUuid = uuidOf(appended);
  if (blockUuid && block.children.length > 0) {
    await insertChildren(window, blockUuid, block.children);
  }
}

async function seedPageTree(window: Page, page: TemplatePage): Promise<void> {
  if (page.tree.content) {
    await appendPageBlock(window, page.name, page.tree);
    return;
  }

  for (const child of page.tree.children) {
    await appendPageBlock(window, page.name, child);
  }
}

async function seedPages(window: Page, pages: TemplatePage[]) {
  if (pages.length === 0) {
    return;
  }

  await waitForLogseqApiReady(window);

  for (const page of pages) {
    await prepareTemplatePage(window, page);
    await seedPageTree(window, page);
  }
}

function resolveLaunchArgs(args: { graphDir?: string; openGraph?: boolean }): {
  shouldOpenGraph: boolean;
  launchArgs: string[];
} {
  const shouldOpenGraph = args.openGraph ?? true;
  const launchArgs =
    shouldOpenGraph && args.graphDir
      ? [args.graphDir, "--no-sandbox", "--disable-gpu", "--disable-software-rasterizer"]
      : ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer"];
  return { shouldOpenGraph, launchArgs };
}

function resolveAppDir(executablePath: string): string | undefined {
  const isAppRun = path.basename(executablePath) === "AppRun";
  return isAppRun ? path.dirname(executablePath) : undefined;
}

function buildLaunchEnv(
  appDir: string | undefined,
  homeDir: string,
  xdgDir: string,
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...(appDir ? { APPDIR: appDir } : {}),
    HOME: homeDir,
    XDG_CONFIG_HOME: xdgDir,
  };
}

async function openGraphWindow(window: Page, graphDir: string): Promise<void> {
  await ensureGraphOpen(window, graphDir);
  await window.waitForSelector("#app, .cp__header", {
    state: "visible",
    timeout: 45_000,
  });
}

export async function seedGraphTemplateFromPages(args: {
  executablePath: string;
  graphDir?: string;
  homeDir: string;
  xdgDir: string;
  templateDir: string;
  openGraph?: boolean;
}) {
  const pagesDir = path.join(args.templateDir, "pages");
  const pages = await readTemplatePages(pagesDir);

  if (pages.length === 0) {
    return;
  }

  const { shouldOpenGraph, launchArgs } = resolveLaunchArgs(args);
  const appDir = resolveAppDir(args.executablePath);

  const app = await electron.launch({
    executablePath: args.executablePath,
    args: launchArgs,
    env: buildLaunchEnv(appDir, args.homeDir, args.xdgDir),
  });

  try {
    const window = await app.firstWindow();
    await window.waitForSelector("#app, .cp__header, .add-graph-btn", {
      state: "visible",
      timeout: 45_000,
    });

    if (shouldOpenGraph && args.graphDir) {
      await openGraphWindow(window, args.graphDir);
    }

    await seedPages(window, pages);
    await window.waitForTimeout(1_000);
  } finally {
    await app.close();
  }
}
