import type { QuartzEmitterPlugin, QuartzTransformerPlugin } from "@quartz-community/types";
import { resolveOptions, runtimeOptions, type DataviewOptions } from "./options";
import { INDEX_FILE, type ClientConfig } from "./shared/types";
import { LOADER_SOURCE, RUNTIME_FILE, STYLES } from "./server/assets";
import { emitDataview } from "./server/emitter";
import { rehypeDataview, remarkDataview } from "./server/transformer";

export type { DataviewOptions } from "./options";
export type { IndexFile, PageRecord, ListRecord, QuerySettings } from "./shared/types";

/** JSON that is safe to place inside an inline <script>. */
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/**
 * Transformer half: turns ```dataviewjs, ```dataview and ```js-engine blocks and `$= …` / `= …`
 * inline queries into placeholders, indexes inline fields and tasks, and adds the small loader
 * script and the styles.
 *
 * Quartz instantiates this plugin once per category it declares, so the transformer and the
 * emitter are separate factories; only this one contributes page resources.
 */
export const DataviewTransformer: QuartzTransformerPlugin<DataviewOptions> = (userOpts) => {
  const opts = resolveOptions(userOpts);
  return {
    name: "Dataview",
    markdownPlugins() {
      return [remarkDataview(opts)];
    },
    htmlPlugins() {
      return [rehypeDataview(opts)];
    },
    externalResources(ctx) {
      const config: ClientConfig = {
        runtime: RUNTIME_FILE,
        index: INDEX_FILE,
        locale: ctx.cfg.configuration.locale ?? "en-US",
        settings: opts.settings,
        options: runtimeOptions(opts),
        obsidianShims: opts.obsidianShims,
      };
      return {
        css: [{ content: STYLES, inline: true }],
        js: [
          {
            loadTime: "afterDOMReady",
            contentType: "inline",
            script: `window.__quartzDataview=${scriptJson(config)};${LOADER_SOURCE}`,
          },
        ],
      };
    },
  };
};

/** Emitter half: writes the public page index and the browser runtime. */
export const DataviewEmitter: QuartzEmitterPlugin<DataviewOptions> = (userOpts) => {
  const opts = resolveOptions(userOpts);
  return {
    name: "DataviewIndex",
    emit: (ctx, content) => emitDataview(ctx, content, opts),
    partialEmit: (ctx, content) => emitDataview(ctx, content, opts),
  };
};
