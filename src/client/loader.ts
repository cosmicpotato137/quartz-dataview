/**
 * Inline loader, included on every page. It stays tiny: when a page (or a popover, or content
 * that was just decrypted) has DataviewJS placeholders, it imports the runtime and hands them
 * over.
 */
import { BLOCK_CLASS, INLINE_CLASS, type ClientConfig, type RuntimeConfig } from "../shared/types";

interface RuntimeModule {
  render(elements: HTMLElement[], config: RuntimeConfig): Promise<void>;
}

type DataviewWindow = Window & {
  __quartzDataview?: ClientConfig;
  __quartzDataviewLoader?: boolean;
};

const PENDING = `.${BLOCK_CLASS}:not([data-dv-state]), .${INLINE_CLASS}:not([data-dv-state])`;
const ALL = `.${BLOCK_CLASS}, .${INLINE_CLASS}`;

(() => {
  const w = window as DataviewWindow;
  const config = w.__quartzDataview;
  if (w.__quartzDataviewLoader || !config) return;
  w.__quartzDataviewLoader = true;

  let runtime: Promise<RuntimeModule> | undefined;

  /** The site root, from the current page's slug (works under a sub-path too). */
  const siteRoot = () => {
    const slug = document.body?.dataset.slug ?? "";
    const depth = slug.split("/").length - 1;
    return new URL(depth > 0 ? "../".repeat(depth) : "./", location.href);
  };

  const run = async (scope: ParentNode = document) => {
    const elements = Array.from(scope.querySelectorAll<HTMLElement>(PENDING));
    if (elements.length === 0) return;
    for (const el of elements) el.dataset.dvState = "pending";

    const root = siteRoot();
    try {
      runtime ??= import(new URL(config.runtime, root).href) as Promise<RuntimeModule>;
      const mod = await runtime;
      await mod.render(elements, { ...config, root: root.href });
    } catch (e) {
      runtime = undefined;
      for (const el of elements) {
        if (el.dataset.dvState !== "pending") continue;
        el.dataset.dvState = "error";
        if (!el.classList.contains(BLOCK_CLASS)) continue;
        const pre = document.createElement("pre");
        pre.className = "dataview dataview-error";
        pre.textContent = `Dataview: could not load the runtime (${e}).`;
        el.replaceChildren(pre);
      }
    }
  };

  document.addEventListener("nav", () => void run());
  document.addEventListener("render", () => void run());

  // Before an SPA navigation swaps the page, detach rendered containers so scripts that are
  // still running (timers, pending fetches) write into the old nodes, not into the next page.
  document.addEventListener("prenav", () => {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(ALL))) {
      el.replaceWith(el.cloneNode(false));
    }
  });

  // Popovers are appended to <body> without a nav/render event.
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes)) {
        if (node instanceof HTMLElement && node.classList.contains("popover")) void run(node);
      }
    }
  }).observe(document.body, { childList: true });

  if (document.readyState !== "loading") void run();
})();
