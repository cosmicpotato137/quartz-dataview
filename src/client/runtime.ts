/**
 * Browser runtime, loaded on demand by the inline loader when a page has DataviewJS
 * placeholders. Exposes a single `render(elements, config)` entry point.
 */
import type { IndexFile, PageRecord, RuntimeConfig } from "../shared/types";
import { BLOCK_CLASS } from "../shared/types";
import {
  BLOCK_PREAMBLE,
  Component,
  DataviewInlineApi,
  FileFetcher,
  INLINE_PREAMBLE,
  asyncEvalInContext,
  errorText,
  setObsidianScope,
  type ApiContext,
} from "./api";
import { Notice, createApp, createObsidianModule } from "./obsidian-app";
import { patchArrayIsArray } from "./data-array";
import { installObsidianShims } from "./obsidian-dom";
import { renderErrorPre, renderValue } from "./render";
import { settings } from "./value";
import { Vault } from "./vault";

let context: Promise<ApiContext> | undefined;
let contextKey: string | undefined;

async function loadContext(config: RuntimeConfig): Promise<ApiContext> {
  const root = new URL(config.root);
  const indexUrl = new URL(config.index, root);
  const res = await fetch(indexUrl.href, { cache: "no-cache" });
  if (!res.ok)
    throw new Error(`could not load the page index (${res.status} ${indexUrl.pathname})`);
  const index = (await res.json()) as IndexFile;
  const vault = new Vault(index, root);
  const files = new FileFetcher((path) => new URL(vault.fileUrl(path), root).href);
  const ctx: ApiContext = {
    vault,
    settings,
    locale: config.locale || navigator.language || "en-US",
    files,
  };
  setObsidianScope(undefined, undefined);
  if (config.obsidianShims) {
    const app = createApp(vault, files, root);
    ctx.app = app;
    currentVault = vault;
    setObsidianScope(app, obsidianModule());
    const w = globalThis as unknown as Record<string, unknown>;
    // Obsidian's globals, for scripts loaded with dv.view (which only see globals).
    if (!("app" in w) || (w.app as { __quartzDataview?: boolean })?.__quartzDataview) {
      w.app = Object.assign(app, { __quartzDataview: true });
    }
    if (!("Notice" in w)) w.Notice = Notice;
  }
  return ctx;
}

let currentVault: Vault | undefined;
let obsidian: ReturnType<typeof createObsidianModule> | undefined;
const obsidianModule = () => (obsidian ??= createObsidianModule(() => currentVault));

function getContext(config: RuntimeConfig): Promise<ApiContext> {
  const key = `${config.root}|${config.index}|${config.obsidianShims}`;
  if (!context || contextKey !== key) {
    contextKey = key;
    context = loadContext(config);
    context.catch(() => {
      context = undefined;
    });
  }
  return context;
}

/** Components of the current page, unloaded when Quartz navigates away. */
let pageComponents: Component[] = [];
let cleanupRegistered = false;

function trackComponent(component: Component) {
  pageComponents.push(component);
  if (!cleanupRegistered && typeof window.addCleanup === "function") {
    cleanupRegistered = true;
    window.addCleanup(() => {
      cleanupRegistered = false;
      const components = pageComponents;
      pageComponents = [];
      for (const c of components) c.unload();
    });
  }
}

async function runBlock(el: HTMLElement, ctx: ApiContext) {
  const path = el.dataset.dvPath ?? "";
  const code = el.dataset.dvSrc ?? "";
  if (el.dataset.dvPage) {
    try {
      ctx.vault.addLocal(JSON.parse(el.dataset.dvPage) as PageRecord);
    } catch {
      // ignore a malformed record; dv.current() falls back to the index
    }
  }
  el.replaceChildren();
  const component = new Component();
  trackComponent(component);
  const dv = new DataviewInlineApi(ctx, el, path, component);
  try {
    await asyncEvalInContext(BLOCK_PREAMBLE + code, dv);
  } catch (e) {
    el.replaceChildren();
    renderErrorPre(el, "Evaluation Error: " + errorText(e));
  }
}

async function runInline(el: HTMLElement, ctx: ApiContext) {
  const path = el.dataset.dvPath ?? "";
  const code = el.dataset.dvSrc ?? "";
  el.replaceChildren();
  const component = new Component();
  trackComponent(component);
  const dv = new DataviewInlineApi(ctx, el, path, component);
  let result: unknown;
  try {
    result = await asyncEvalInContext(INLINE_PREAMBLE + code, dv);
  } catch (e) {
    const error = document.createElement("code");
    error.className = "dataview dataview-error";
    error.textContent = `Dataview (for inline JS query '${code}'): ${e}`;
    el.replaceChildren(error);
    return;
  }
  if (result === undefined) return;
  renderValue(result as never, el, path, ctx, false);
}

/** Render the given DataviewJS placeholders (blocks and inline queries). */
export async function render(elements: HTMLElement[], config: RuntimeConfig): Promise<void> {
  Object.assign(settings, config.settings);
  patchArrayIsArray();
  if (config.obsidianShims) installObsidianShims();

  let ctx: ApiContext;
  try {
    ctx = await getContext(config);
  } catch (e) {
    for (const el of elements) {
      el.replaceChildren();
      if (el.classList.contains(BLOCK_CLASS)) renderErrorPre(el, `Dataview: ${errorText(e)}`);
      el.dataset.dvState = "error";
    }
    return;
  }

  for (const el of elements) {
    el.dataset.dvState = "running";
    try {
      if (el.classList.contains(BLOCK_CLASS)) await runBlock(el, ctx);
      else await runInline(el, ctx);
    } finally {
      el.dataset.dvState = "done";
    }
  }
}
