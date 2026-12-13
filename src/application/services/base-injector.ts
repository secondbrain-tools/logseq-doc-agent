import type { ComponentInjector, LogseqApi } from "../ports";
import { InjectionPosition } from "../../domain/logseq";

export interface InjectionConfig {
  position: InjectionPosition;
  containerClass?: string; // Optional class for the injected container
  targetSelector?: string; // e.g. '.block-main-container'
}

export abstract class BaseBlockInjector<TData> {
  protected validUuidsCache: Set<string> = new Set();
  protected observer: MutationObserver | null = null;
  protected observerDebounceTimer: any = null;

  constructor(
    protected componentInjector: ComponentInjector,
    protected logseqApi: LogseqApi,
    protected logPrefix: string,
  ) {}

  protected abstract getInjectionConfig(): InjectionConfig;
  protected abstract getComponent(): Promise<any>;
  protected abstract parseProperty(content: string, blockId: string): TData | null;
  protected abstract getComponentProps(blockId: string, data: TData, blockContent?: string): any;
  protected abstract getQuery(currentPage: any): string;

  /** Override to true in subclasses that need the block's plain-text content passed to props. */
  protected fetchBlockContent(): boolean {
    return false;
  }

  /**
   * Executes the injection process
   */
  public async execute() {
    try {
      // Get current page to scope the query
      const currentPage = await this.logseqApi.getCurrentPage();
      if (!currentPage) {
        console.log(`[${this.logPrefix}] No current page found, skipping injection.`);
        this.handleNoPage();
        return;
      }

      console.log(
        `[${this.logPrefix}] Current page: ${currentPage.originalName || currentPage.name} (${currentPage.uuid})`,
      );

      // Query DB
      const query = this.getQuery(currentPage);
      console.log(`[${this.logPrefix}] Running query: ${query}`);

      const blocksFromDb = (await this.logseqApi.q(query)) || [];
      const count = blocksFromDb.length;

      console.log(`[${this.logPrefix}] DB query found ${count} blocks.`);

      this.handleQueryResults(count, blocksFromDb);

      // Build set of valid block UUIDs from DB and update cache
      const validUuids = new Set(blocksFromDb.map((b: any) => b.uuid));
      this.validUuidsCache = validUuids as Set<string>;

      // Cleanup stale controls
      this.cleanupStaleControls(this.validUuidsCache);

      // Initial injection
      await this.injectFromCache();

      // Setup Observer for virtualization
      this.setupObserver();
    } catch (error) {
      console.error(`[${this.logPrefix}] Error executing injector:`, error);
    }
  }

  public dispose() {
    console.log(`[${this.logPrefix}] Disposing...`);
    this.onDispose();

    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.observerDebounceTimer) {
      clearTimeout(this.observerDebounceTimer);
    }

    if ("dispose" in this.componentInjector) {
      (this.componentInjector as any).dispose();
    }
  }

  protected handleNoPage() {}
  protected handleQueryResults(count: number, blocks: any[]) {}
  protected onDispose() {}

  protected async injectFromCache() {
    try {
      const elements = this.resolveInjectionTargets(this.validUuidsCache);
      if (!elements) return;

      // Lazy component loading breaks the services <-> usecase <-> component
      // import cycle; the specifier is author-time-known but must load on demand.
      const component = await this.getComponent();

      for (const element of elements) {
        try {
          await this.injectForElement(element, component);
        } catch (e) {
          console.error(`[${this.logPrefix}] Error processing element:`, e);
        }
      }
    } catch (e) {
      console.error(`[${this.logPrefix}] Error in injectFromCache:`, e);
    }
  }

  /** Maps cached UUIDs to DOM elements; null when the cache is empty (nothing to inject). */
  private resolveInjectionTargets(validUuids: Set<string>): HTMLElement[] | null {
    if (validUuids.size === 0) return null;
    return this.componentInjector.findBlockElements(Array.from(validUuids));
  }

  private async injectForElement(element: HTMLElement, component: unknown): Promise<void> {
    const blockId = this.componentInjector.getBlockIdFromElement(element);
    if (!blockId) return;

    const config = this.getInjectionConfig();

    // Determine injection target (default to element, but prefer config.targetSelector)
    const targetElement = this.resolveInjectionTarget(element, blockId, config);
    if (!targetElement) return;

    // Scoped Duplicate Detection
    if (this.checkForExistingInjection(targetElement)) {
      console.log(
        `[${this.logPrefix}] Skipping ${blockId}: Injected component already present`,
      );
      return;
    }

    const data = await this.fetchBlockData(blockId);
    if (!data) return;

    await this.injectComponentIntoTarget(targetElement, blockId, component, config, data);
  }

  /** Returns the element to inject into, or null to skip (strict: selector not found). */
  private resolveInjectionTarget(
    element: HTMLElement,
    blockId: string,
    config: InjectionConfig,
  ): HTMLElement | null {
    if (!config.targetSelector) return element;

    const targetContainer = element.querySelector(config.targetSelector);
    if (targetContainer) return targetContainer as HTMLElement;

    // Strict behavior: if target selector is specified but not found, skip injection
    console.warn(
      `[${this.logPrefix}] Skipping ${blockId}: Target selector ${config.targetSelector} not found.`,
    );
    return null;
  }

  /** Fetches and parses the block property; null (with a warning) when missing or unparseable. */
  private async fetchBlockData(blockId: string): Promise<TData | null> {
    const propertyName = this.getPropertyName();
    const rawContent = await this.logseqApi.Editor.getBlockPropertyContent(
      blockId,
      propertyName,
    );

    if (rawContent) return this.parseProperty(rawContent, blockId);

    console.warn(
      `[${this.logPrefix}] Property ${propertyName} not found or empty for ${blockId}.`,
    );
    // No fallback to getBlock() as it masks issues
    return null;
  }

  private async injectComponentIntoTarget(
    targetElement: HTMLElement,
    blockId: string,
    component: unknown,
    config: InjectionConfig,
    data: TData,
  ): Promise<void> {
    const props = this.getComponentProps(blockId, data, await this.fetchBlockText(blockId));

    const container = this.componentInjector.injectComponentWithPosition(
      targetElement,
      component,
      config.position,
      props,
    );

    // Add identifier class for duplicate detection if needed
    if (config.containerClass) {
      container.classList.add(config.containerClass);
    }
  }

  /** Block plain-text content for props when enabled; undefined when unavailable (non-fatal). */
  private async fetchBlockText(blockId: string): Promise<string | undefined> {
    if (!this.fetchBlockContent()) return undefined;
    try {
      return (await this.logseqApi.Editor.getBlockText(blockId)) ?? undefined;
    } catch {
      // non-fatal — preview just won't show
      return undefined;
    }
  }

  protected setupObserver() {
    if (this.observer) return;

    const doc = (window as any).parent?.document || document;
    const mainContainer = doc.getElementById("app-container") || doc.body;

    if (!mainContainer) {
      console.warn(`[${this.logPrefix}] Could not find main container for observer`);
      return;
    }

    console.log(`[${this.logPrefix}] Setting up MutationObserver`);

    this.observer = new MutationObserver((mutations) => {
      let shouldUpdate = false;
      for (const mutation of mutations) {
        if (mutation.type === "childList" && mutation.addedNodes.length > 0) {
          shouldUpdate = true;
          break;
        }
      }

      if (shouldUpdate) {
        if (this.observerDebounceTimer) clearTimeout(this.observerDebounceTimer);
        this.observerDebounceTimer = setTimeout(() => {
          this.injectFromCache();
        }, 200);
      }
    });

    this.observer.observe(mainContainer, {
      childList: true,
      subtree: true,
    });
  }

  protected cleanupStaleControls(validUuids: Set<string>) {
    const doc = (window as any).parent?.document || document;
    const selector = this.getComponentSelector();

    // Dynamic container class check
    const config = this.getInjectionConfig();
    const containerClass = config.containerClass;

    if (!selector) return;

    const allControls = doc.querySelectorAll(selector);
    // console.log(`[${this.logPrefix}] Cleanup: Found ${allControls.length} existing controls`);

    allControls.forEach((control: HTMLElement) => {
      const blockElement = control.closest("[blockid]");
      if (blockElement) {
        const blockId = blockElement.getAttribute("blockid");
        if (blockId && !validUuids.has(blockId)) {
          console.log(`[${this.logPrefix}] Removing stale control for block ${blockId}`);

          // Try to find container using configured class if available
          let container: HTMLElement | null = null;

          if (containerClass) {
            container = control.closest(`.${containerClass}`) as HTMLElement;
          }

          // Fallback to parent if no container class or not found (though structure should be consistent)
          if (!container) {
            container = control.parentElement;
          }

          if (container && "removeComponent" in this.componentInjector) {
            this.componentInjector.removeComponent(container);
          } else {
            control.remove();
          }
        }
      }
    });
  }

  protected abstract getPropertyName(): string;

  // Selector to find the injected component (e.g. '.lda-merge-controls')
  protected abstract getComponentSelector(): string;

  // Check if the current target element already has the component
  protected checkForExistingInjection(target: HTMLElement): boolean {
    const selector = this.getComponentSelector();
    return !!target.querySelector(selector);
  }

  // For specific class based checks if needed
  protected getComponentClassIdentifier(): string {
    return "";
  }
}
