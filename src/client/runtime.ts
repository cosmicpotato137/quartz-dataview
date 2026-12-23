/**
 * Browser runtime, loaded on demand by the inline loader when a page has placeholders. Exposes a
 * single `render(elements, config)` entry point that runs DataviewJS, DQL and JS Engine
 * placeholders.
 */
import type { IndexFile, PageRecord, RuntimeConfig } from "../shared/types";
import { PLACEHOLDER_SELECTOR } from "../shared/types";
import {
  BLOCK_PREAMBLE,
  Component,
  DataviewInlineApi,
  FileFetcher,
  INLINE_PREAMBLE,
  asyncEvalInContext,
  dataviewApi,
  errorText,
  runDataviewBlock,
  runDataviewInline,
  setObsidianScope,
  unavailable,
  type ApiContext,
} from "./api";
import { patchArrayIsArray } from "./data-array";
import { setFunctionLocale } from "./dql/functions";
import { InstanceId, JsEngineAPI, runJsEngineBlock, type JsEngineEnv } from "./js-engine/engine";
import { configureMarkdown } from "./markdown";
import {
  MarkdownRenderChild,
  Notice,
  createApp,
  createObsidianModule,
  registerPlugin,
  type ObsidianApp,
} from "./obsidian-app";
import { installObsidianShims } from "./obsidian-dom";
import { renderErrorPre, renderValue } from "./render";
import { settings } from "./value";
import { Vault } from "./vault";

const PENDING = `${PLACEHOLDER_SELECTOR}:not([data-dv-state])`;
/** Code that renders code that renders… stops here. */
const MAX_NESTING = 8;
/** Placeholders created by rendered markdown, per page view. */
const MAX_NESTED_RUNS = 200;

let context: Promise<ApiContext> | undefined;
let contextKey: string | undefined;
let currentVault: Vault | undefined;
let obsidian: ReturnType<typeof createObsidianModule> | undefined;
const obsidianModule = () => (obsidian ??= createObsidianModule(() => currentVault));

type Global = Record<string, unknown> & { DataviewAPI?: { __quartzDataview?: boolean } };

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
    options: config.options,
  };
  currentVault = vault;
  setObsidianScope(undefined, undefined);
  const w = globalThis as unknown as Global;
  if (config.obsidianShims) {
    const app = createApp(vault, files, root);
    ctx.app = app;
    setObsidianScope(app, obsidianModule());
    // Obsidian's globals, for scripts loaded with dv.view (which only see globals).
    if (!("app" in w) || (w.app as { __quartzDataview?: boolean })?.__quartzDataview) {
      w.app = Object.assign(app, { __quartzDataview: true });
    }
    if (!("Notice" in w)) w.Notice = Notice;
    if (!("moment" in w)) w.moment = obsidianModule().moment;
  }

  // Dataview's global API, and the plugins the site provides through `app.plugins`.
  const api = dataviewApi(ctx);
  if (!w.DataviewAPI || w.DataviewAPI.__quartzDataview) {
    w.DataviewAPI = Object.assign(api, { __quartzDataview: true });
  }
  const env = jsEngineEnv(ctx, config);
  for (const app of new Set([ctx.app, env.app])) {
    if (!app) continue;
    registerPlugin(app, "dataview", { api, name: "Dataview", version: api.version.current });
    registerPlugin(app, "js-engine", {
      api: new JsEngineAPI(env, InstanceId.create("PLUGIN")),
      name: "JS Engine",
    });
  }
  return ctx;
}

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

const engines = new WeakMap<ApiContext, JsEngineEnv>();

/** What JS Engine blocks run with; `app` is always built for `engine.query`. */
function jsEngineEnv(ctx: ApiContext, config: RuntimeConfig): JsEngineEnv {
  let env = engines.get(ctx);
  if (!env) {
    const app: ObsidianApp = ctx.app ?? createApp(ctx.vault, ctx.files, ctx.vault.root);
    env = {
      ctx,
      app,
      appGlobal: ctx.app ?? unavailable("app"),
      obsidian: config.obsidianShims ? obsidianModule() : unavailable("obsidian"),
      track: trackComponent,
    };
    engines.set(ctx, env);
  }
  return env;
}

/** Components of the current page, unloaded when Quartz navigates away. */
let pageComponents: Component[] = [];
let cleanupRegistered = false;
let nestedRuns = 0;

function trackComponent(component: Component) {
  pageComponents.push(component);
  if (!cleanupRegistered && typeof window.addCleanup === "function") {
    cleanupRegistered = true;
    window.addCleanup(() => {
      cleanupRegistered = false;
      nestedRuns = 0;
      const components = pageComponents;
      pageComponents = [];
      for (const c of components) c.unload();
    });
  }
}

async function runBlockJs(el: HTMLElement, code: string, path: string, ctx: ApiContext) {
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

async function runInlineJs(el: HTMLElement, code: string, path: string, ctx: ApiContext) {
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

async function runElement(el: HTMLElement, ctx: ApiContext, config: RuntimeConfig) {
  const path = el.dataset.dvPath ?? "";
  const code = el.dataset.dvSrc ?? "";
  const inline = el.hasAttribute("data-dv-inline");
  switch (el.dataset.dvKind) {
    case "dataviewjs":
      return inline ? runInlineJs(el, code, path, ctx) : runBlockJs(el, code, path, ctx);
    case "dataview":
      return inline
        ? runDataviewInline(el, code, path, ctx)
        : runDataviewBlock(el, code, path, ctx);
    case "js-engine": {
      const component = new MarkdownRenderChild(el);
      trackComponent(component);
      return runJsEngineBlock(jsEngineEnv(ctx, config), el, code, path, component);
    }
  }
}

/** How many placeholders enclose `el`. */
function nesting(el: HTMLElement): number {
  let depth = 0;
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (p.hasAttribute("data-dv-kind")) depth++;
  }
  return depth;
}

/** Run placeholders that markdown rendered in the browser produced (nested code blocks). */
function runNested(root: HTMLElement, config: RuntimeConfig) {
  const found = Array.from(root.querySelectorAll<HTMLElement>(PENDING));
  if (found.length === 0) return;
  const elements: HTMLElement[] = [];
  for (const el of found) {
    if (nesting(el) > MAX_NESTING || nestedRuns >= MAX_NESTED_RUNS) {
      el.dataset.dvState = "error";
      if (!el.hasAttribute("data-dv-inline")) {
        renderErrorPre(el, "Dataview: too many nested queries; not running this one.");
      }
      continue;
    }
    nestedRuns++;
    el.dataset.dvState = "pending";
    elements.push(el);
  }
  // After the code that rendered them has returned control.
  if (elements.length > 0) void Promise.resolve().then(() => render(elements, config));
}

/** Render the given placeholders (DataviewJS, DQL and JS Engine; blocks and inline queries). */
export async function render(elements: HTMLElement[], config: RuntimeConfig): Promise<void> {
  Object.assign(settings, config.settings);
  setFunctionLocale(config.locale || undefined);
  patchArrayIsArray();
  if (config.obsidianShims) installObsidianShims();
  configureMarkdown(config.options, (root) => runNested(root, config));

  let ctx: ApiContext;
  try {
    ctx = await getContext(config);
  } catch (e) {
    for (const el of elements) {
      el.replaceChildren();
      if (!el.hasAttribute("data-dv-inline")) renderErrorPre(el, `Dataview: ${errorText(e)}`);
      el.dataset.dvState = "error";
    }
    return;
  }

  // Register the page's own record first, so every query on it sees the current page (also for
  // unlisted pages and full copies of encrypted ones).
  for (const el of elements) {
    if (!el.dataset.dvPage) continue;
    try {
      ctx.vault.addLocal(JSON.parse(el.dataset.dvPage) as PageRecord);
    } catch {
      // ignore a malformed record; queries fall back to the index
    }
  }

  for (const el of elements) {
    el.dataset.dvState = "running";
    try {
      await runElement(el, ctx, config);
    } catch (e) {
      renderErrorPre(el, `Dataview: ${errorText(e)}`);
    } finally {
      el.dataset.dvState = "done";
    }
  }
}
