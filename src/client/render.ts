/**
 * Rendering of Dataview values, lists, tables and task lists into the DOM.
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan): src/ui/render.ts and
 * the Preact views in src/ui/markdown.tsx, src/ui/views/{table,list,task}-view.tsx. Markup and
 * CSS classes match Dataview's so existing CSS snippets keep working.
 */
import type { QuerySettings } from "../shared/types";
import { DataArray } from "./data-array";
import {
  imageDimensions,
  imageHtml,
  isImagePath,
  renderCompactMarkdown,
  renderInlineMarkdown,
} from "./markdown";
import { renderMinimalDate, renderMinimalDuration } from "./normalize";
import { Groupings, Values, Widgets, type Grouping, type Literal } from "./value";
import type { Vault } from "./vault";

export interface RenderContext {
  vault: Vault;
  settings: QuerySettings;
  locale: string;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  parent: Node,
  tag: K,
  cls?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  parent.appendChild(element);
  return element;
}

const text = (parent: Node, value: string) => parent.appendChild(document.createTextNode(value));

/** A `<pre>` with an error message. */
export function renderErrorPre(container: HTMLElement, error: string): HTMLElement {
  const pre = el(container, "pre", "dataview dataview-error");
  text(pre, error);
  return pre;
}

/** An inline `<code>` with an error message. */
export function renderErrorCode(container: HTMLElement, error: string): HTMLElement {
  const code = el(container, "code", "dataview dataview-error");
  text(code, error);
  return code;
}

/** An error in a placeholder: a `<pre>` in a block; an inline query shows nothing. */
export function renderPlaceholderError(placeholder: HTMLElement, error: string) {
  if (!placeholder.hasAttribute("data-dv-inline")) renderErrorPre(placeholder, error);
}

/** Dataview's centred "no results" box. */
export function renderErrorMessage(container: HTMLElement, message: string): HTMLElement {
  const box = el(container, "div", "dataview dataview-error-box");
  text(el(box, "p", "dataview dataview-error-message"), message);
  return box;
}

/** Prettily render a value into a container (Dataview's `renderValue`, synchronously). */
export function renderValue(
  field: Literal | undefined,
  container: HTMLElement,
  originFile: string,
  ctx: RenderContext,
  expandList = false,
  context: "root" | "list" = "root",
  depth = 0,
): void {
  const { settings, vault, locale } = ctx;
  if (depth > settings.maxRecursiveRenderDepth) {
    text(container, "...");
    return;
  }

  if (Values.isNull(field)) {
    renderCompactMarkdown(settings.renderNullAs, container, vault, originFile);
  } else if (Values.isDate(field)) {
    text(container, renderMinimalDate(field, settings, locale));
  } else if (Values.isDuration(field)) {
    text(container, renderMinimalDuration(field));
  } else if (Values.isString(field) || Values.isBoolean(field) || Values.isNumber(field)) {
    renderCompactMarkdown("" + field, container, vault, originFile);
  } else if (Values.isLink(field)) {
    renderCompactMarkdown(field.markdown(), container, vault, originFile);
  } else if (Values.isHtml(field)) {
    container.appendChild(field);
  } else if (Values.isWidget(field)) {
    if (Widgets.isListPair(field)) {
      renderValue(field.key, container, originFile, ctx, expandList, context, depth);
      text(container, ": ");
      renderValue(field.value, container, originFile, ctx, expandList, context, depth);
    } else if (Widgets.isExternalLink(field)) {
      const a = el(container, "a", "external-link");
      a.textContent = field.display ?? field.url;
      a.rel = "noopener";
      a.target = "_blank";
      a.href = field.url;
    } else {
      text(container, `<unknown widget '${field.$widget}>`);
    }
  } else if (Values.isFunction(field)) {
    text(container, "<function>");
  } else if (Values.isArray(field) || DataArray.isDataArray(field)) {
    const items = field as Iterable<Literal> & { length: number };
    if (expandList) {
      const list = el(
        container,
        "ul",
        "dataview dataview-ul " +
          (context === "list" ? "dataview-result-list-ul" : "dataview-result-list-root-ul"),
      );
      for (const child of items) {
        const li = el(list, "li", "dataview-result-list-li");
        renderValue(child, li, originFile, ctx, expandList, "list", depth + 1);
      }
    } else {
      if (items.length === 0) {
        text(container, "<empty list>");
        return;
      }
      const span = el(container, "span", "dataview dataview-result-list-span");
      let first = true;
      for (const val of items) {
        if (first) first = false;
        else text(span, ", ");
        renderValue(val, span, originFile, ctx, expandList, "list", depth + 1);
      }
    }
  } else if (Values.isObject(field)) {
    const name = (field as object)?.constructor?.name;
    if (name && name !== "Object") {
      text(container, `<${name}>`);
      return;
    }
    if (expandList) {
      const list = el(container, "ul", "dataview dataview-ul dataview-result-object-ul");
      for (const [key, value] of Object.entries(field)) {
        const li = el(list, "li", "dataview dataview-li dataview-result-object-li");
        text(li, key + ": ");
        renderValue(value, li, originFile, ctx, expandList, "list", depth + 1);
      }
    } else {
      if (Object.keys(field).length === 0) {
        text(container, "<empty object>");
        return;
      }
      const span = el(container, "span", "dataview dataview-result-object-span");
      let first = true;
      for (const [key, value] of Object.entries(field)) {
        if (first) first = false;
        else text(span, ", ");
        text(span, key + ": ");
        renderValue(value, span, originFile, ctx, expandList, "list", depth + 1);
      }
    }
  } else {
    text(container, "Unrecognized: " + JSON.stringify(field));
  }
}

/** Dataview's `<Lit>` component, used for list items and table cells. */
export function renderLit(
  value: Literal | undefined,
  container: HTMLElement,
  sourcePath: string,
  ctx: RenderContext,
  inline = false,
  depth = 0,
): void {
  const { settings, vault, locale } = ctx;
  if (depth >= settings.maxRecursiveRenderDepth) {
    text(container, "...");
    return;
  }

  if (Values.isNull(value)) {
    renderInlineMarkdown(settings.renderNullAs, container, vault, sourcePath);
  } else if (Values.isString(value)) {
    renderInlineMarkdown(value, container, vault, sourcePath);
  } else if (Values.isNumber(value) || Values.isBoolean(value)) {
    text(container, "" + value);
  } else if (Values.isDate(value)) {
    text(container, renderMinimalDate(value, settings, locale));
  } else if (Values.isDuration(value)) {
    text(container, renderMinimalDuration(value));
  } else if (Values.isLink(value)) {
    if (value.embed && isImagePath(value.path)) {
      const resolved = vault.resolve(value.path, sourcePath);
      const [width, height] = imageDimensions(value.display);
      const holder = document.createElement("span");
      holder.innerHTML = imageHtml(
        vault.fileUrl(resolved ?? value.path),
        value.path,
        width,
        height,
      );
      container.appendChild(holder.firstChild!);
    } else {
      renderInlineMarkdown(value.markdown(), container, vault, sourcePath);
    }
  } else if (Values.isHtml(value)) {
    container.appendChild(value);
  } else if (Values.isWidget(value)) {
    if (Widgets.isListPair(value)) {
      renderLit(value.key, container, sourcePath, ctx);
      text(container, ": ");
      renderLit(value.value, container, sourcePath, ctx);
    } else if (Widgets.isExternalLink(value)) {
      const a = el(container, "a", "external-link");
      a.href = value.url;
      a.rel = "noopener";
      a.target = "_blank";
      a.textContent = value.display ?? value.url;
    } else {
      text(el(container, "b"), `<unknown widget '${value.$widget}'>`);
    }
  } else if (Values.isFunction(value)) {
    text(container, "<function>");
  } else if (Values.isArray(value) || DataArray.isDataArray(value)) {
    const items = value as Iterable<Literal> & { length: number };
    if (!inline) {
      const ul = el(container, "ul", "dataview dataview-ul dataview-result-list-ul");
      for (const sub of items) {
        renderLit(sub, el(ul, "li", "dataview-result-list-li"), sourcePath, ctx, inline, depth + 1);
      }
    } else {
      if (items.length === 0) {
        text(container, "<Empty List>");
        return;
      }
      const span = el(container, "span", "dataview dataview-result-list-span");
      let index = 0;
      for (const sub of items) {
        if (index++ > 0) text(span, ", ");
        renderLit(sub, span, sourcePath, ctx, inline, depth + 1);
      }
    }
  } else if (Values.isObject(value)) {
    const name = (value as object)?.constructor?.name;
    if (name && name !== "Object") {
      text(container, `<${name}>`);
      return;
    }
    if (!inline) {
      const ul = el(container, "ul", "dataview dataview-ul dataview-result-object-ul");
      for (const [key, sub] of Object.entries(value)) {
        const li = el(ul, "li", "dataview dataview-li dataview-result-object-li");
        text(li, key + ": ");
        renderLit(sub, li, sourcePath, ctx, inline, depth + 1);
      }
    } else {
      if (Object.keys(value).length === 0) {
        text(container, "<Empty Object>");
        return;
      }
      const span = el(container, "span", "dataview dataview-result-object-span");
      let index = 0;
      for (const [key, sub] of Object.entries(value)) {
        if (index++ > 0) text(span, ", ");
        text(span, key + ": ");
        renderLit(sub, span, sourcePath, ctx, inline, depth + 1);
      }
    }
  } else {
    text(container, `<Unrecognized: ${JSON.stringify(value)}>`);
  }
}

function resultCount(container: HTMLElement, count: number, ctx: RenderContext) {
  if (ctx.settings.showResultCount)
    text(el(container, "span", "dataview small-text"), String(count));
}

const toArray = <T>(values: Iterable<T> | null | undefined): T[] =>
  values === null || values === undefined ? [] : Array.from(values);

/** `dv.list()` output. */
export function renderListView(
  container: HTMLElement,
  items: Iterable<Literal>,
  sourcePath: string,
  ctx: RenderContext,
) {
  const ul = el(container, "ul", "dataview list-view-ul");
  for (const item of items) renderLit(item, el(ul, "li"), sourcePath, ctx);
}

/** `dv.table()` output. */
export function renderTableView(
  container: HTMLElement,
  headings: Iterable<string>,
  values: Iterable<unknown>,
  sourcePath: string,
  ctx: RenderContext,
) {
  const rows = toArray(values);
  const table = el(container, "table", "dataview table-view-table");
  const headerRow = el(el(table, "thead", "table-view-thead"), "tr", "table-view-tr-header");
  let index = 0;
  for (const heading of headings) {
    const th = el(headerRow, "th", "table-view-th");
    renderInlineMarkdown(String(heading ?? ""), th, ctx.vault, sourcePath);
    if (index++ === 0) resultCount(th, rows.length, ctx);
  }
  const tbody = el(table, "tbody", "table-view-tbody");
  for (const row of rows) {
    const tr = el(tbody, "tr");
    const cells =
      Array.isArray(row) || DataArray.isDataArray(row)
        ? (row as Iterable<Literal>)
        : [row as Literal];
    for (const cell of cells) renderLit(cell, el(tr, "td"), sourcePath, ctx);
  }
  if (ctx.settings.warnOnEmptyResult && rows.length === 0) {
    renderErrorMessage(container, "Dataview: No results to show for table query.");
  }
}

type ListItem = Record<string, any>;

const listId = (item: ListItem) => `${item.path}:${item.line}`;

/** Every item under `item` (inclusive), by id. */
function enumerateChildren(item: ListItem, output: Map<string, ListItem>) {
  if (!output.has(listId(item))) output.set(listId(item), item);
  for (const child of toArray(item.children as Iterable<ListItem>))
    enumerateChildren(child, output);
}

function replaceChildren(elements: ListItem[], lookup: Map<string, ListItem>): ListItem[] {
  return elements.map((element) => {
    element.children = replaceChildren(toArray(element.children as Iterable<ListItem>), lookup);
    return lookup.get(listId(element)) ?? element;
  });
}

/**
 * Dataview's nestItems: items whose parent is shown (directly or as a descendant of another
 * item) render under it rather than again at the top level.
 */
export function nestItems(raw: ListItem[]): ListItem[] {
  const elements = new Map<string, ListItem>();
  for (const item of raw) elements.set(listId(item), item);
  for (const item of raw) enumerateChildren(item, elements);
  const roots = raw.filter(
    (item) =>
      item.parent === undefined ||
      item.parent === null ||
      !elements.has(`${item.path}:${item.parent}`),
  );
  return replaceChildren(roots, elements);
}

function renderTaskItems(container: HTMLElement, items: ListItem[], ctx: RenderContext) {
  if (items.length === 0 && ctx.settings.warnOnEmptyResult) {
    renderErrorMessage(container, "Dataview: No results to show for task query.");
    return;
  }
  const ul = el(container, "ul", "contains-task-list");
  for (const item of nestItems(items)) {
    let li: HTMLLIElement;
    if (item.task) {
      const checked = item.status !== " ";
      li = el(ul, "li", "dataview task-list-item" + (checked ? " is-checked" : ""));
      li.dataset.task = item.status ?? "";
      const box = el(li, "input", "dataview task-list-item-checkbox");
      box.type = "checkbox";
      box.defaultChecked = checked;
      box.checked = checked;
      box.disabled = true;
    } else {
      li = el(ul, "li", "dataview task-list-basic-item");
    }
    renderInlineMarkdown(item.visual ?? item.text ?? "", li, ctx.vault, item.path ?? "");
    const children = toArray(item.children as Iterable<ListItem>);
    if (children.length > 0) renderTaskItems(li, children, ctx);
  }
}

/** `dv.taskList()` output: optionally grouped, recursively. */
export function renderTaskView(
  container: HTMLElement,
  items: Grouping<ListItem>,
  sourcePath: string,
  ctx: RenderContext,
) {
  const list = toArray(items as Iterable<any>);
  if (list.length > 0 && Groupings.isGrouping(list)) {
    for (const group of list) {
      const h4 = el(container, "h4");
      renderLit(group.key, h4, sourcePath, ctx);
      resultCount(h4, Groupings.count(toArray(group.rows)), ctx);
      renderTaskView(el(container, "div", "dataview result-group"), group.rows, sourcePath, ctx);
    }
  } else {
    renderTaskItems(container, list, ctx);
  }
}
