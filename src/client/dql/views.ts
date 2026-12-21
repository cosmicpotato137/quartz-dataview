/**
 * Rendering of DQL queries (```dataview blocks, `dv.execute`) and inline `= expressions`.
 *
 * Follows obsidian-dataview's views (MIT, Copyright (c) 2021 Michael Brenan):
 * src/ui/views/{table,list,task,calendar,inline}-view.
 */
import { DateTime, Info } from "luxon";
import {
  renderErrorMessage,
  renderErrorPre,
  renderLit,
  renderTableView,
  renderTaskView,
  renderValue,
  type RenderContext,
} from "../render";
import { escapeHtml } from "../markdown";
import { getFileTitle } from "../normalize";
import type { Link } from "../value";
import {
  executeCalendar,
  executeInline,
  executeList,
  executeTable,
  executeTask,
  type QueryEnvironment,
} from "./engine";
import { parseField, parseQuery } from "./parse";

export type DqlContext = QueryEnvironment & RenderContext;

const el = <K extends keyof HTMLElementTagNameMap>(parent: Node, tag: K, cls?: string) => {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  parent.appendChild(element);
  return element;
};

/** Run a DQL query and render its view into `container`. */
export async function renderQuery(
  container: HTMLElement,
  source: string,
  origin: string,
  ctx: DqlContext,
): Promise<void> {
  const parsed = parseQuery(source);
  if (!parsed.successful) {
    renderErrorPre(container, "Dataview: " + parsed.error);
    return;
  }
  const query = parsed.value;
  const fail = (error: string) => renderErrorPre(container, "Dataview: " + error);

  switch (query.header.type) {
    case "table": {
      const result = await executeTable(query, ctx, origin);
      if (!result.successful) return void fail(result.error);
      renderTableView(container, result.value.names, result.value.data, origin, ctx);
      return;
    }
    case "list": {
      const result = await executeList(query, ctx, origin);
      if (!result.successful) return void fail(result.error);
      if (result.value.data.length === 0 && ctx.settings.warnOnEmptyResult) {
        renderErrorMessage(container, "Dataview: No results to show for list query.");
        return;
      }
      const ul = el(container, "ul", "dataview list-view-ul");
      for (const item of result.value.data) renderLit(item, el(ul, "li"), origin, ctx);
      return;
    }
    case "task": {
      const result = await executeTask(query, ctx, origin);
      if (!result.successful) return void fail(result.error);
      const div = el(container, "div", "dataview dataview-container");
      renderTaskView(div, result.value.tasks, origin, ctx);
      return;
    }
    case "calendar": {
      const result = await executeCalendar(query, ctx, origin);
      if (!result.successful) return void fail(result.error);
      if (result.value.data.length === 0 && ctx.settings.warnOnEmptyResult) {
        renderErrorPre(container, "Dataview: Query returned 0 results.");
        return;
      }
      renderCalendar(container, result.value.data, ctx);
      return;
    }
  }
}

/** Evaluate an inline `= expression` and render its value (or an inline error). */
export function renderInlineQuery(
  container: HTMLElement,
  expression: string,
  origin: string,
  ctx: DqlContext,
): void {
  const parsed = parseField(expression);
  const result = parsed.successful ? executeInline(parsed.value, ctx, origin) : parsed;
  if (!result.successful) {
    const error = el(container, "code", "dataview dataview-error");
    error.textContent = `Dataview (for inline query '${expression}'): ${result.error}`;
    return;
  }
  container.classList.add("dataview-inline-query");
  renderValue(result.value, container, origin, ctx, false);
}

// ---------------------------------------------------------------------------------- calendar

/** A month calendar with a dot per page on its date (Dataview's CALENDAR view). */
function renderCalendar(
  container: HTMLElement,
  data: { date: DateTime; link: Link }[],
  ctx: DqlContext,
) {
  const byDay = new Map<string, Link[]>();
  for (const { date, link } of data) {
    if (!date || typeof date.toFormat !== "function" || !date.isValid) continue;
    const key = date.toFormat("yyyyLLdd");
    byDay.set(key, [...(byDay.get(key) ?? []), link]);
  }

  const locale = ctx.locale;
  const startOfWeek = Info.getStartOfWeek?.({ locale }) ?? 7;
  const weekdays = Info.weekdays("short", { locale });
  const root = el(container, "div", "dataview dataview-calendar");
  let month = DateTime.local().setLocale(locale).startOf("month");

  const draw = () => {
    root.replaceChildren();
    const nav = el(root, "div", "dataview-calendar-nav");
    const title = el(nav, "span", "dataview-calendar-title");
    el(title, "span", "dataview-calendar-month").textContent = month.toFormat("LLLL");
    title.append(" ");
    el(title, "span", "dataview-calendar-year").textContent = month.toFormat("yyyy");
    const buttons = el(nav, "span", "dataview-calendar-buttons");
    const button = (label: string, text: string, onClick: () => void) => {
      const b = el(buttons, "button", "dataview-calendar-button");
      b.type = "button";
      b.textContent = text;
      b.setAttribute("aria-label", label);
      b.addEventListener("click", () => {
        onClick();
        draw();
      });
    };
    button("Previous month", "‹", () => (month = month.minus({ months: 1 })));
    button(
      "Current month",
      "Today",
      () => (month = DateTime.local().setLocale(locale).startOf("month")),
    );
    button("Next month", "›", () => (month = month.plus({ months: 1 })));

    const table = el(root, "table", "dataview-calendar-table");
    const head = el(el(table, "thead"), "tr");
    for (let i = 0; i < 7; i++) {
      el(head, "th").textContent = weekdays[(startOfWeek - 1 + i) % 7] ?? "";
    }
    const body = el(table, "tbody");
    const offset = (month.weekday - startOfWeek + 7) % 7;
    let day = month.minus({ days: offset });
    const today = DateTime.local().toFormat("yyyyLLdd");
    do {
      const row = el(body, "tr");
      for (let i = 0; i < 7; i++, day = day.plus({ days: 1 })) {
        const key = day.toFormat("yyyyLLdd");
        const links = byDay.get(key) ?? [];
        const cell = el(row, "td", "dataview-calendar-day");
        if (day.month !== month.month) cell.classList.add("adjacent-month");
        if (key === today) cell.classList.add("today");
        if (links.length > 0) cell.classList.add("has-notes");
        el(cell, "div", "dataview-calendar-day-number").textContent = String(day.day);
        if (links.length === 0) continue;
        const dots = el(cell, "div", "dataview-calendar-dots");
        for (const link of links) {
          const path = ctx.vault.resolve(link.path) ?? link.path;
          dots.insertAdjacentHTML(
            "beforeend",
            `<a href="${escapeHtml(ctx.vault.pageUrl(path))}" class="internal internal-link dataview-calendar-dot" data-slug="${escapeHtml(
              ctx.vault.slugOf(path),
            )}" title="${escapeHtml(link.display ?? getFileTitle(path))}" aria-label="${escapeHtml(
              link.display ?? getFileTitle(path),
            )}"></a>`,
          );
        }
      }
    } while (day.month === month.month);
  };
  draw();
}
