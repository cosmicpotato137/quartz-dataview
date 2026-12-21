import type { Element, Root as HtmlRoot } from "hast";
import type { Code, InlineCode, Nodes, Parent, Root } from "mdast";
import type { VFile } from "vfile";
import type { ResolvedOptions } from "../options";
import { blockKind, inlineKind } from "../shared/languages";
import { BLOCK_CLASSES, INLINE_CLASSES, type PlaceholderKind } from "../shared/types";
import { extractMetadata } from "./extract";
import { buildPageRecord, pagePath } from "./records";

/** mdast node that remark-rehype turns into the element described by `data`. */
interface PlaceholderNode {
  type: "dataviewPlaceholder";
  data: {
    hName: "div" | "span";
    hProperties: Record<string, string | string[] | boolean>;
    hChildren: [];
  };
  position?: Nodes["position"];
}

function blockPlaceholder(
  kind: PlaceholderKind,
  lang: string,
  code: string,
  path: string,
  position: Nodes["position"],
): PlaceholderNode {
  return {
    type: "dataviewPlaceholder",
    data: {
      hName: "div",
      hProperties: {
        className: [BLOCK_CLASSES[kind], `block-language-${lang}`],
        dataDvKind: kind,
        dataDvPath: path,
        dataDvSrc: code,
      },
      hChildren: [],
    },
    position,
  };
}

function inlinePlaceholder(
  kind: "dataviewjs" | "dataview",
  code: string,
  path: string,
  position: Nodes["position"],
): PlaceholderNode {
  return {
    type: "dataviewPlaceholder",
    data: {
      hName: "span",
      hProperties: {
        className: [INLINE_CLASSES[kind], "dataview"],
        dataDvKind: kind,
        dataDvInline: true,
        dataDvPath: path,
        dataDvSrc: code,
      },
      hChildren: [],
    },
    position,
  };
}

/**
 * Markdown phase: swap ```dataviewjs, ```dataview and ```js-engine blocks and `$= …` / `= …`
 * inline queries for placeholders the browser runtime fills in, and collect inline fields / list
 * items for the page index.
 */
export function remarkDataview(opts: ResolvedOptions) {
  return () => (tree: Root, file: VFile) => {
    const path = pagePath(file.data) ?? String(file.data.slug ?? "") + ".md";
    const source = String(file.value ?? "");

    // Extract before replacing anything so line numbers refer to the original text.
    const meta =
      opts.indexLists || opts.indexInlineFields
        ? extractMetadata(tree, source, { lists: opts.indexLists, fields: opts.indexInlineFields })
        : {};

    let hasQueries = false;
    const replaceIn = (parent: Parent) => {
      for (let i = 0; i < parent.children.length; i++) {
        const node = parent.children[i] as Nodes;
        let placeholder: PlaceholderNode | undefined;
        if (node.type === "code") {
          const lang = (node as Code).lang ?? "";
          const kind = blockKind(lang, opts);
          if (kind)
            placeholder = blockPlaceholder(kind, lang, (node as Code).value, path, node.position);
        } else if (node.type === "inlineCode") {
          const query = inlineKind((node as InlineCode).value, opts);
          if (query) placeholder = inlinePlaceholder(query.kind, query.code, path, node.position);
        } else if ("children" in node) {
          replaceIn(node as Parent);
        }
        if (placeholder) {
          parent.children[i] = placeholder as unknown as Parent["children"][number];
          hasQueries = true;
        }
      }
    };
    replaceIn(tree);

    file.data.dataview = { ...meta, size: Buffer.byteLength(source), hasQueries };
  };
}

/**
 * HTML phase: give the page's first placeholder the page's own record, so queries work on pages
 * that are left out of the public index (unlisted) or published there only in part (encrypted —
 * the placeholder is encrypted along with the rest of the page). The runtime registers it
 * before running any placeholder of the page.
 */
export function rehypeDataview(opts: ResolvedOptions) {
  return () => (tree: HtmlRoot, file: VFile) => {
    if (!file.data.dataview?.hasQueries) return;
    const record = buildPageRecord(file.data, opts, false);
    if (!record) return;

    const first = (node: HtmlRoot | Element): Element | undefined => {
      for (const child of node.children) {
        if (child.type !== "element") continue;
        if (child.properties?.dataDvKind !== undefined) return child;
        const found = first(child);
        if (found) return found;
      }
      return undefined;
    };
    const placeholder = first(tree);
    if (placeholder) placeholder.properties.dataDvPage = JSON.stringify(record);
  };
}
