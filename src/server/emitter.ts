import fs from "node:fs/promises";
import path from "node:path";
import type { BuildCtx, FilePath, ProcessedContent } from "@quartz-community/types";
import type { ResolvedOptions } from "../options";
import { INDEX_FILE, INDEX_VERSION, type IndexFile, type PageRecord } from "../shared/types";
import { RUNTIME_FILE, RUNTIME_SOURCE } from "./assets";
import { buildPageRecord } from "./records";

/** Extensions that page-type plugins render (e.g. .canvas, .base); they are not copied as files. */
function pageTypeExtensions(ctx: BuildCtx): Set<string> {
  const exts = new Set<string>([".md"]);
  const plugins = ctx.cfg.plugins as { pageTypes?: { fileExtensions?: string[] }[] } | undefined;
  for (const pageType of plugins?.pageTypes ?? []) {
    for (const ext of pageType.fileExtensions ?? []) exts.add(ext.toLowerCase());
  }
  return exts;
}

/** Build the public page index from the published (already filtered) content. */
export function buildIndex(
  ctx: BuildCtx,
  content: ProcessedContent[],
  opts: ResolvedOptions,
): IndexFile {
  // Only real notes: page types also hand emitters virtual pages (folder and tag listings).
  const onDisk = new Set((ctx.allFiles ?? []).map((f) => String(f).replace(/\\/g, "/")));
  const pages: PageRecord[] = [];
  for (const [, file] of content) {
    const data = file.data;
    const rel = String(data.relativePath ?? "").replace(/\\/g, "/");
    if (!rel.endsWith(".md")) continue;
    if (onDisk.size > 0 && !onDisk.has(rel)) continue;
    if (data.stealth === true) continue;
    if (data.unlisted === true && !opts.includeUnlisted) continue;
    const record = buildPageRecord(data, opts, data.encrypted === true);
    if (record) pages.push(record);
  }
  pages.sort((a, b) => a.path.localeCompare(b.path));

  // Non-markdown files Quartz copies verbatim — what dv.io.load / dv.view / dv.io.csv can fetch.
  const skip = pageTypeExtensions(ctx);
  const files = (ctx.allFiles ?? [])
    .map((f) => String(f).replace(/\\/g, "/"))
    .filter((f) => !skip.has(path.extname(f).toLowerCase()))
    .sort();

  return { version: INDEX_VERSION, pages, files };
}

async function writeFile(ctx: BuildCtx, rel: string, content: string): Promise<FilePath> {
  const dest = path.join(ctx.argv.output, rel);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, content);
  return dest as FilePath;
}

export async function emitDataview(
  ctx: BuildCtx,
  content: ProcessedContent[],
  opts: ResolvedOptions,
): Promise<FilePath[]> {
  const index = buildIndex(ctx, content, opts);
  return [
    await writeFile(ctx, INDEX_FILE, JSON.stringify(index)),
    await writeFile(ctx, RUNTIME_FILE, RUNTIME_SOURCE),
  ];
}
