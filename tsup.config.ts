import { defineConfig } from "tsup";
import type { Plugin } from "esbuild";
import path from "path";

/**
 * Browser code ships inside dist/index.js as source text:
 *
 * - `import code from "bundle-iife:<path>"` bundles <path> into a minified IIFE (a classic <script>);
 * - `import code from "bundle-esm:<path>"` bundles <path> into a minified ES module (loaded with import()).
 *
 * `.scss` imports are compiled to CSS text.
 */
const clientBundlePlugin: Plugin = {
  name: "client-bundle",
  setup(build) {
    build.onResolve({ filter: /^bundle-(iife|esm):/ }, (args) => {
      const [, format, rel] = /^bundle-(iife|esm):(.*)$/.exec(args.path)!;
      const file = path.resolve(args.resolveDir, rel!);
      return {
        // A project-relative path keeps dist/ (and its source map) the same on every machine.
        path: path.relative(process.cwd(), file).split(path.sep).join("/"),
        namespace: "client-bundle",
        pluginData: { format, file },
      };
    });

    build.onLoad({ filter: /.*/, namespace: "client-bundle" }, async (args) => {
      const esbuild = await import("esbuild");
      const result = await esbuild.build({
        entryPoints: [args.pluginData.file],
        bundle: true,
        write: false,
        minify: true,
        metafile: true,
        platform: "browser",
        format: args.pluginData.format === "esm" ? "esm" : "iife",
        target: "es2020",
        legalComments: "eof",
      });
      const js = result.outputFiles?.[0]?.text;
      if (!js) throw new Error(`client-bundle: no output for ${args.pluginData.file}`);
      return {
        contents: js,
        loader: "text",
        watchFiles: Object.keys(result.metafile.inputs).map((p) => path.resolve(p)),
      };
    });

    build.onLoad({ filter: /\.scss$/ }, async (args) => {
      const sass = await import("sass");
      const result = sass.compile(args.path, { style: "compressed" });
      return { contents: result.css, loader: "text" };
    });
  },
};

const SINGLETON_EXTERNALS = [
  "preact",
  "preact/hooks",
  "preact/jsx-runtime",
  "preact/compat",
  "@jackyzha0/quartz",
  "@jackyzha0/quartz/*",
  "vfile",
  "vfile/*",
  "unified",
];

export default defineConfig({
  entry: {
    index: "src/index.ts",
  },
  format: ["esm"],
  dts: true,
  tsconfig: "tsconfig.build.json",
  sourcemap: true,
  clean: true,
  treeshake: true,
  target: "es2022",
  splitting: false,
  noExternal: [/.*/],
  external: SINGLETON_EXTERNALS,
  outDir: "dist",
  platform: "node",
  esbuildPlugins: [clientBundlePlugin],
});
