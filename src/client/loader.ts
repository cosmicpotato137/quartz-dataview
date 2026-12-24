/**
 * Inline loader, included on every page. It stays tiny: when a page (or a popover, or content
 * that was just decrypted) has DataviewJS, DQL or JS Engine placeholders, it imports the runtime
 * and hands them over.
 */
import {
  PENDING_SELECTOR,
  PLACEHOLDER_SELECTOR,
  type ClientConfig,
  type RuntimeConfig,
} from "../shared/types";

interface RuntimeModule {
  render(elements: HTMLElement[], config: RuntimeConfig): Promise<void>;
}

type DataviewWindow = Window & {
  __quartzDataview?: ClientConfig;
  __quartzDataviewLoader?: boolean;
};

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
    const elements = Array.from(scope.querySelectorAll<HTMLElement>(PENDING_SELECTOR));
    if (elements.length === 0) return;
    for (const el of elements) el.dataset.dvState = "pending";

    const root = siteRoot();
    try {
      // The first time, fetch the page index while the runtime downloads.
      const index = runtime
        ? undefined
        : fetch(new URL(config.index, root).href, { cache: "no-cache" });
      index?.catch(() => undefined);
      runtime ??= import(new URL(config.runtime, root).href) as Promise<RuntimeModule>;
      const mod = await runtime;
      await mod.render(elements, { ...config, root: root.href, indexResponse: index });
    } catch (e) {
      runtime = undefined;
      for (const el of elements) {
        if (el.dataset.dvState !== "pending") continue;
        el.dataset.dvState = "error";
        if (el.hasAttribute("data-dv-inline")) continue;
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
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(PLACEHOLDER_SELECTOR))) {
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
