import type { SidebarInjector } from "../ports";

export class AddToSidebarUseCase {
  constructor(private sidebarInjector: SidebarInjector) {}

  async showAnalysisSidebar(
    evaluationData: any,
    blockId?: string,
    icon?: string,
    blockText?: string,
  ) {
    // Dynamic import breaks the services <-> usecase <-> component import cycle;
    // the sidebar content only loads when the user opens the report.
    const { default: AnalysisSidebarContent } = await import(
      "../../ui/components/AnalysisSidebarContent.svelte"
    );
    this.sidebarInjector.injectIntoSidebar(
      AnalysisSidebarContent,
      { evaluationData, blockText, blockId },
      "Analysis Report",
      icon,
    );
  }
}
