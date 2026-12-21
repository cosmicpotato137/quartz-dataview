/**
 * Markdown rendering for Dataview output (Obsidian renders every string value as markdown).
 * Uses marked, extended with Obsidian syntax: [[wikilinks]], ![[embeds]], #tags, ==highlights==
 * and %%comments%%. Links point at the Quartz pages they resolve to.
 */
import { Marked, type Tokens, type TokenizerAndRendererExtension } from "marked";
import { slugTag } from "@quartz-community/utils/path";
import { blockKind, inlineKind } from "../shared/languages";
import {
  BLOCK_CLASSES,
  INLINE_CLASSES,
  type PlaceholderKind,
  type RuntimeOptions,
} from "../shared/types";
import { getExtension } from "./normalize";
import { parseInnerLink } from "./parse";
import type { Vault } from "./vault";

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "bmp",
  "svg",
  "webp",
  "avif",
  "jxl",
  "tif",
  "tiff",
]);

export const isImagePath = (path: string) => IMAGE_EXTENSIONS.has(getExtension(path).toLowerCase());

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

/** The page being rendered for; set for the duration of one synchronous parse. */
let current: { vault: Vault; origin: string } | undefined;

/**
 * Code blocks and inline queries in rendered markdown run, as they do in Obsidian (where
 * `MarkdownRenderer` applies every code block processor). Set by the runtime.
 */
let options: RuntimeOptions | undefined;
let placeholderRunner: ((root: HTMLElement) => void) | undefined;

export function configureMarkdown(
  runtimeOptions: RuntimeOptions,
  runner: (root: HTMLElement) => void,
) {
  options = runtimeOptions;
  placeholderRunner = runner;
}

/** HTML of a placeholder the runtime fills in. */
function placeholderHtml(
  kind: PlaceholderKind,
  inline: boolean,
  lang: string,
  code: string,
  path: string,
): string {
  const classes = inline
    ? `${INLINE_CLASSES[kind as "dataview"]} dataview`
    : `${BLOCK_CLASSES[kind]} block-language-${lang}`;
  const tag = inline ? "span" : "div";
  return (
    `<${tag} class="${escapeHtml(classes)}" data-dv-kind="${kind}"${inline ? ' data-dv-inline=""' : ""}` +
    ` data-dv-path="${escapeHtml(path)}" data-dv-src="${escapeHtml(code)}"></${tag}>`
  );
}

/** `300` or `300x200` image sizes from an embed's display text. */
export function imageDimensions(display?: string): [string?, string?] {
  const m = /^\s*(\d+)(?:\s*x\s*(\d+))?\s*$/.exec(display ?? "");
  return m ? [m[1], m[2]] : [];
}

export function imageHtml(src: string, alt: string, width?: string, height?: string): string {
  return (
    `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"` +
    (width ? ` width="${width}"` : "") +
    (height ? ` height="${height}"` : "") +
    ">"
  );
}

/** HTML for an internal link to a vault path (page or file), resolved like Obsidian does. */
export function internalLinkHtml(
  vault: Vault,
  origin: string,
  target: string,
  subpath: string | undefined,
  labelHtml: string,
  alias: boolean,
): string {
  const resolved = vault.resolve(target, origin);
  let href: string;
  let slug: string | undefined;
  if (resolved && vault.isFile(resolved)) {
    href = vault.fileUrl(resolved);
  } else {
    const page = resolved ?? (target === "" ? origin : target);
    href = vault.pageUrl(page, subpath);
    slug = vault.slugOf(page);
  }
  const cls = "internal internal-link" + (alias ? " alias" : "");
  const slugAttr = slug ? ` data-slug="${escapeHtml(slug)}"` : "";
  return `<a href="${escapeHtml(href)}" class="${cls}"${slugAttr}>${labelHtml}</a>`;
}

function wikilinkHtml(embed: boolean, inner: string): string {
  const { vault, origin } = current!;
  const link = parseInnerLink(inner);
  if (embed && isImagePath(link.path)) {
    const resolved = vault.resolve(link.path, origin);
    const [width, height] = imageDimensions(link.display);
    const alt = width ? link.path : (link.display ?? link.path);
    return imageHtml(vault.fileUrl(resolved ?? link.path), alt, width, height);
  }
  const label =
    link.display ?? link.path + (link.subpath ? (link.path ? " > " : "") + link.subpath : "");
  return internalLinkHtml(
    vault,
    origin,
    link.path,
    link.subpath,
    escapeHtml(label),
    !!link.display,
  );
}

const wikilink: TokenizerAndRendererExtension = {
  name: "wikilink",
  level: "inline",
  start(src) {
    const index = src.indexOf("[[");
    if (index < 0) return undefined;
    return index > 0 && src[index - 1] === "!" ? index - 1 : index;
  },
  tokenizer(src) {
    const m = /^(!?)\[\[([^[\]\n]+?)\]\]/.exec(src);
    if (!m) return undefined;
    return { type: "wikilink", raw: m[0], embed: m[1] === "!", inner: m[2] };
  },
  renderer(token) {
    return wikilinkHtml(token.embed as boolean, token.inner as string);
  },
};

const TAG = /^#([^\u2000-\u206F\u2E00-\u2E7F'!"#$%&()*+,.:;<=>?@^`{|}~[\]\\\s]+)/u;

const tag: TokenizerAndRendererExtension = {
  name: "obsidianTag",
  level: "inline",
  start(src) {
    const m = /(^|[\s(])#[^\s#]/.exec(src);
    return m ? m.index + m[1]!.length : undefined;
  },
  tokenizer(src, tokens) {
    const m = TAG.exec(src);
    if (!m || /^[\d/]+$/.test(m[1]!)) return undefined;
    const previous = tokens[tokens.length - 1] as Tokens.Generic | undefined;
    if (previous && !/[\s(]$/.test(previous.raw)) return undefined;
    return { type: "obsidianTag", raw: m[0], tag: m[1] };
  },
  renderer(token) {
    const slug = slugTag(token.tag as string);
    const href = current!.vault.siteUrl(`tags/${slug}`);
    return `<a href="${escapeHtml(href)}" class="tag-link internal internal-link">${escapeHtml(slug)}</a>`;
  },
};

const highlight: TokenizerAndRendererExtension = {
  name: "highlight",
  level: "inline",
  start(src) {
    const index = src.indexOf("==");
    return index < 0 ? undefined : index;
  },
  tokenizer(src) {
    const m = /^==(?=\S)([\s\S]*?\S)==/.exec(src);
    if (!m) return undefined;
    return { type: "highlight", raw: m[0], tokens: this.lexer.inlineTokens(m[1]!) };
  },
  renderer(token) {
    return `<mark>${this.parser.parseInline(token.tokens ?? [])}</mark>`;
  },
};

const comment: TokenizerAndRendererExtension = {
  name: "obsidianComment",
  level: "inline",
  start(src) {
    const index = src.indexOf("%%");
    return index < 0 ? undefined : index;
  },
  tokenizer(src) {
    const m = /^%%[\s\S]*?%%/.exec(src);
    return m ? { type: "obsidianComment", raw: m[0] } : undefined;
  },
  renderer() {
    return "";
  },
};

const isExternal = (href: string) => /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//");

function splitHref(href: string): [string, string | undefined] {
  let decoded = href;
  try {
    decoded = decodeURI(href);
  } catch {
    // keep as is
  }
  const hash = decoded.indexOf("#");
  return hash < 0 ? [decoded, undefined] : [decoded.slice(0, hash), decoded.slice(hash + 1)];
}

/** Quartz's names for callout types (obsidian-flavored-markdown's calloutMapping). */
const CALLOUT_TYPES: Record<string, string> = {
  note: "note",
  abstract: "abstract",
  summary: "abstract",
  tldr: "abstract",
  info: "info",
  todo: "todo",
  tip: "tip",
  hint: "tip",
  important: "tip",
  success: "success",
  check: "success",
  done: "success",
  question: "question",
  help: "question",
  faq: "question",
  warning: "warning",
  attention: "warning",
  caution: "warning",
  failure: "failure",
  missing: "failure",
  fail: "failure",
  danger: "danger",
  error: "danger",
  bug: "bug",
  example: "example",
  quote: "quote",
  cite: "quote",
};

const CALLOUT = /^\[!([\w-]+)\|?(.+?)?\]([+-]?)[ \t]*(.*)$/;

/** HTML of a callout, with Quartz's markup so the theme styles it. */
export function calloutHtml(
  type: string,
  titleHtml: string,
  bodyHtml: string,
  fold: "" | "+" | "-" = "",
  metadata?: string,
): string {
  const canonical = CALLOUT_TYPES[type.toLowerCase()] ?? type.toLowerCase();
  // No `is-collapsible`: Quartz's callout script binds a toggle to those on every `render`
  // event, which would double up with the one `activateMarkdown` adds.
  const classes = ["callout", canonical];
  if (fold === "-") classes.push("is-collapsed");
  const attrs =
    `class="${escapeHtml(classes.join(" "))}" data-callout="${escapeHtml(canonical)}"` +
    (fold ? ' data-callout-fold=""' : "") +
    (metadata ? ` data-callout-metadata="${escapeHtml(metadata)}"` : "");
  return (
    `<blockquote ${attrs}><div class="callout-title"><div class="callout-icon"></div>` +
    `<div class="callout-title-inner"><p>${titleHtml}</p></div>` +
    (fold ? '<div class="fold-callout-icon callout-fold"></div>' : "") +
    `</div>` +
    (bodyHtml.trim() ? `<div class="callout-content">${bodyHtml}</div>` : "") +
    `</blockquote>`
  );
}

const md = new Marked({ gfm: true, breaks: true, async: false });
md.use({
  extensions: [comment, wikilink, highlight, tag],
  renderer: {
    blockquote(token: Tokens.Blockquote) {
      const [firstLine = "", ...rest] = token.text.split("\n");
      const m = CALLOUT.exec(firstLine);
      if (!m) return false;
      const [, type = "note", metadata, fold, title] = m;
      const titleHtml = title
        ? (md.parseInline(title, { async: false }) as string)
        : escapeHtml(type.charAt(0).toUpperCase() + type.slice(1).replace(/-/g, " "));
      const body = md.parse(rest.join("\n"), { async: false }) as string;
      return calloutHtml(type, titleHtml, body, fold as "" | "+" | "-", metadata);
    },
    code(token: Tokens.Code) {
      const lang = (token.lang ?? "").trim().split(/\s+/)[0] ?? "";
      const kind = current && options ? blockKind(lang, options) : undefined;
      if (!kind) return false;
      return placeholderHtml(kind, false, lang, token.text, current!.origin);
    },
    codespan(token: Tokens.Codespan) {
      const query = current && options ? inlineKind(token.text, options) : undefined;
      if (!query) return false;
      return placeholderHtml(query.kind, true, "", query.code, current!.origin);
    },
    link(token: Tokens.Link) {
      const label = this.parser.parseInline(token.tokens);
      const title = token.title ? ` title="${escapeHtml(token.title)}"` : "";
      if (isExternal(token.href)) {
        return `<a href="${escapeHtml(token.href)}" class="external external-link" rel="noopener noreferrer"${title}>${label}</a>`;
      }
      if (token.href.startsWith("#"))
        return `<a href="${escapeHtml(token.href)}"${title}>${label}</a>`;
      const [target, anchor] = splitHref(token.href);
      const { vault, origin } = current!;
      return internalLinkHtml(vault, origin, target, anchor, label, true);
    },
    image(token: Tokens.Image) {
      if (isExternal(token.href)) return imageHtml(token.href, token.text);
      const { vault, origin } = current!;
      const [target] = splitHref(token.href);
      const resolved = vault.resolve(target, origin);
      return imageHtml(vault.fileUrl(resolved ?? target), token.text);
    },
  },
});

/** Render markdown to HTML for a page. */
export function markdownToHtml(markdown: string, vault: Vault, origin: string): string {
  current = { vault, origin };
  try {
    return md.parse(markdown, { async: false }) as string;
  } finally {
    current = undefined;
  }
}

/**
 * Make freshly inserted markdown work: collapsible callouts toggle (Quartz only binds those on
 * navigation), and code blocks / inline queries in it run.
 */
export function activateMarkdown(root: HTMLElement) {
  for (const callout of Array.from(
    root.querySelectorAll<HTMLElement>(".callout[data-callout-fold]"),
  )) {
    if (callout.dataset.dvCallout) continue;
    callout.dataset.dvCallout = "";
    const title = callout.querySelector<HTMLElement>(":scope > .callout-title");
    const content = callout.querySelector<HTMLElement>(":scope > .callout-content");
    if (!title || !content) continue;
    content.style.gridTemplateRows = callout.classList.contains("is-collapsed") ? "0fr" : "1fr";
    title.addEventListener("click", () => {
      const collapsed = callout.classList.toggle("is-collapsed");
      content.style.gridTemplateRows = collapsed ? "0fr" : "1fr";
    });
  }
  if (placeholderRunner && root.querySelector("[data-dv-kind]:not([data-dv-state])")) {
    placeholderRunner(root);
  }
}

/**
 * Render markdown as blocks into `container` (Obsidian's `MarkdownRenderer.render`): headings,
 * lists, tables, callouts, code blocks — and the code blocks Dataview and JS Engine run.
 */
export function renderMarkdownBlock(
  markdown: string,
  container: HTMLElement,
  vault: Vault,
  origin: string,
): void {
  const holder = document.createElement("div");
  holder.innerHTML = markdownToHtml(markdown, vault, origin);
  const nodes = Array.from(holder.childNodes).filter(
    (n) => n.nodeType !== 3 || n.textContent!.trim() !== "",
  );
  container.append(...nodes);
  activateMarkdown(container);
}

/** Plain text that markdown would leave unchanged. */
const PLAIN = /^[\p{L}\p{N} ,'"()?;/\u2013\u2014-]*$/u;

function fill(target: HTMLElement, markdown: string, vault: Vault, origin: string) {
  if (PLAIN.test(markdown)) {
    target.textContent = markdown;
    return;
  }
  target.innerHTML = markdownToHtml(markdown, vault, origin);
  // Drop the trailing newline marked leaves after block elements.
  while (target.lastChild?.nodeType === 3 && target.lastChild.textContent!.trim() === "") {
    target.lastChild.remove();
  }
  activateMarkdown(target);
}

/**
 * Dataview's renderCompactMarkdown: render into a new span; if the result is a single
 * paragraph, unwrap it so the value sits inline.
 */
export function renderCompactMarkdown(
  markdown: string,
  container: HTMLElement,
  vault: Vault,
  origin: string,
): void {
  const sub = document.createElement("span");
  container.appendChild(sub);
  fill(sub, markdown, vault, origin);
  const paragraph = sub.querySelector(":scope > p");
  if (sub.children.length === 1 && paragraph) {
    while (paragraph.firstChild) sub.appendChild(paragraph.firstChild);
    sub.removeChild(paragraph);
  }
}

/** Dataview's inline `<Markdown>` component: a span with every paragraph unwrapped. */
export function renderInlineMarkdown(
  markdown: string,
  container: HTMLElement,
  vault: Vault,
  origin: string,
): HTMLElement {
  const span = document.createElement("span");
  container.appendChild(span);
  fill(span, markdown, vault, origin);
  let paragraph = span.querySelector("p");
  while (paragraph) {
    paragraph.replaceWith(...Array.from(paragraph.childNodes));
    paragraph = span.querySelector("p");
  }
  return span;
}
