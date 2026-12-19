import type { Element, Root as HtmlRoot } from "hast";
import type { Code, InlineCode, Nodes, Parent, Root } from "mdast";
import type { VFile } from "vfile";
import type { ResolvedOptions } from "../options";
import { BLOCK_CLASS, INLINE_CLASS } from "../shared/types";
import { extractMetadata } from "./extract";
import { buildPageRecord, pagePath } from "./records";

/** mdast node that remark-rehype turns into the element described by `data`. */
interface PlaceholderNode {
  type: "dataviewjsPlaceholder";
  data: {
    hName: "div" | "span";
    hProperties: Record<string, string | string[]>;
    hChildren: [];
  };
}

function placeholder(
  kind: "block" | "inline",
  code: string,
  path: string,
  position: Nodes["position"],
): PlaceholderNode & { position?: Nodes["position"] } {
  return {
    type: "dataviewjsPlaceholder",
    data: {
      hName: kind === "block" ? "div" : "span",
      hProperties: {
        className:
          kind === "block"
            ? [BLOCK_CLASS, "block-language-dataviewjs"]
            : [INLINE_CLASS, "dataview"],
        dataDvPath: path,
        dataDvSrc: code,
      },
      hChildren: [],
    },
    position,
  };
}

/**
 * Markdown phase: swap ```dataviewjs blocks and `$= …` inline queries for placeholders the
 * browser runtime fills in, and collect inline fields / list items for the page index.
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
        if (node.type === "code" && (node as Code).lang === opts.dataviewJsKeyword) {
          parent.children[i] = placeholder(
            "block",
            (node as Code).value,
            path,
            node.position,
          ) as unknown as Parent["children"][number];
          hasQueries = true;
        } else if (
          opts.enableInlineDataviewJs &&
          node.type === "inlineCode" &&
          (node as InlineCode).value.startsWith(opts.inlineJsQueryPrefix)
        ) {
          const code = (node as InlineCode).value.substring(opts.inlineJsQueryPrefix.length).trim();
          parent.children[i] = placeholder(
            "inline",
            code,
            path,
            node.position,
          ) as unknown as Parent["children"][number];
          hasQueries = true;
        } else if ("children" in node) {
          replaceIn(node as Parent);
        }
      }
    };
    replaceIn(tree);

    file.data.dataview = { ...meta, size: Buffer.byteLength(source), hasQueries };
  };
}

/**
 * HTML phase: give each block placeholder the current page's own record, so `dv.current()`
 * works on pages that are left out of the public index (unlisted) or published there only in
 * part (encrypted — the placeholder is encrypted along with the rest of the page).
 */
export function rehypeDataview(opts: ResolvedOptions) {
  return () => (tree: HtmlRoot, file: VFile) => {
    if (!file.data.dataview?.hasQueries) return;
    const record = buildPageRecord(file.data, opts, false);
    if (!record) return;
    const json = JSON.stringify(record);

    const visit = (node: HtmlRoot | Element) => {
      for (const child of node.children) {
        if (child.type !== "element") continue;
        const cls = child.properties?.className;
        if (Array.isArray(cls) && cls.includes(BLOCK_CLASS)) {
          child.properties.dataDvPage = json;
        } else {
          visit(child);
        }
      }
    };
    visit(tree);
  };
}
