(() => {
  const diagrams = document.querySelectorAll("#mdbook-content pre.mermaid");
  if (!diagrams.length) return;

  const dialog = document.createElement("dialog");
  dialog.className = "lda-diagram-dialog";
  dialog.setAttribute("aria-labelledby", "lda-diagram-title");
  dialog.innerHTML = `
    <header class="lda-diagram-header">
      <h2 id="lda-diagram-title">Enlarged diagram</h2>
      <button type="button" class="lda-diagram-button" aria-label="Close" title="Close" autofocus>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18">
          <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      </button>
    </header>
    <div class="lda-diagram-viewport" role="region" aria-label="Diagram" tabindex="0"></div>
  `;
  document.body.append(dialog);
  const viewport = dialog.querySelector(".lda-diagram-viewport");
  dialog.querySelector("button").addEventListener("click", () => dialog.close());

  // Keep mdBook's document shortcuts from intercepting Escape or scroll keys.
  dialog.addEventListener("keydown", (event) => event.stopPropagation());

  for (const diagram of diagrams) {
    const connect = () => {
      const svg = diagram.querySelector(":scope > svg[viewBox]");
      if (!svg || !svg.viewBox.baseVal.width) return false;

      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "lda-diagram-enlarge";
      trigger.textContent = "Enlarge diagram";
      trigger.setAttribute("aria-haspopup", "dialog");
      diagram.before(trigger);

      const enlarge = () => {
        // Move the existing SVG so Mermaid's internal IDs and links stay unique.
        diagram.style.minBlockSize = `${diagram.getBoundingClientRect().height}px`;
        viewport.style.setProperty("--lda-diagram-width", `${svg.viewBox.baseVal.width}px`);
        viewport.append(svg);
        dialog.showModal();
        viewport.scrollTo(0, 0);
        dialog.addEventListener(
          "close",
          () => {
            diagram.append(svg);
            diagram.style.removeProperty("min-block-size");
            trigger.focus({ preventScroll: true });
          },
          { once: true },
        );
      };
      trigger.addEventListener("click", enlarge);
      diagram.classList.add("lda-diagram-preview");
      diagram.addEventListener("click", (event) => {
        if (svg.contains(event.target) && !event.target.closest("a")) enlarge();
      });
      return true;
    };

    if (!connect()) {
      const observer = new MutationObserver(() => {
        if (connect()) observer.disconnect();
      });
      observer.observe(diagram, { childList: true });
    }
  }
})();
