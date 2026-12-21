/**
 * Which code blocks and inline code run, shared by the build (transformer) and the browser
 * (markdown rendered by scripts).
 */
import { JS_ENGINE_LANGUAGES, type PlaceholderKind, type RuntimeOptions } from "./types";

/** What runs a code block of language `lang`, if anything. */
export function blockKind(lang: string, opts: RuntimeOptions): PlaceholderKind | undefined {
  if (lang === "dataview" && opts.enableDataview) return "dataview";
  if (lang === opts.dataviewJsKeyword && opts.enableDataviewJs) return "dataviewjs";
  if (JS_ENGINE_LANGUAGES.includes(lang) && opts.enableJsEngine) return "js-engine";
  return undefined;
}

/**
 * What runs inline code `text`, and the code without its prefix. JS queries (`$=`) are checked
 * first, as Dataview does.
 */
export function inlineKind(
  text: string,
  opts: RuntimeOptions,
): { kind: "dataviewjs" | "dataview"; code: string } | undefined {
  const trimmed = text.trim();
  const js = opts.inlineJsQueryPrefix;
  if (
    opts.enableDataviewJs &&
    opts.enableInlineDataviewJs &&
    js.length > 0 &&
    trimmed.startsWith(js)
  ) {
    const code = trimmed.substring(js.length).trim();
    return code ? { kind: "dataviewjs", code } : undefined;
  }
  const dql = opts.inlineQueryPrefix;
  if (opts.enableInlineDataview && dql.length > 0 && trimmed.startsWith(dql)) {
    const code = trimmed.substring(dql.length).trim();
    return code ? { kind: "dataview", code } : undefined;
  }
  return undefined;
}
