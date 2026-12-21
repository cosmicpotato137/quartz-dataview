/**
 * Markdown export of query results: `dv.markdownTable`, `dv.markdownList`,
 * `dv.markdownTaskList` and `dv.queryMarkdown`.
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan): src/ui/export/markdown.ts.
 */
import type { QuerySettings } from "../../shared/types";
import { nestItems } from "../render";
import { Groupings, Values, Widgets, type Grouping, type Literal } from "../value";

export interface ExportSettings {
  /** Use HTML lists inside table cells. Default: true. */
  allowHtml: boolean;
}

type Settings = QuerySettings & Partial<ExportSettings>;

const escapeTable = (text: string) => text.split(/(?!\\)\|/i).join("\\|");

const padright = (text: string, padding: string, length: number) =>
  text.length >= length ? text : text + padding.repeat(length - text.length);

function rawTableLiteral(value: Literal, allowHtml: boolean, settings: Settings): string {
  if (!allowHtml) return Values.toString(value, settings);
  if (Values.isArray(value)) {
    return `<ul>${Array.from(value)
      .map((v) => "<li>" + tableLiteral(v, allowHtml, settings) + "</li>")
      .join("")}</ul>`;
  }
  if (Values.isObject(value)) {
    const inner = Object.entries(value)
      .map(
        ([k, v]) =>
          `<li><b>${tableLiteral(k, allowHtml, settings)}</b>: ${tableLiteral(v, allowHtml, settings)}</li>`,
      )
      .join("");
    return `<ul>${inner}</ul>`;
  }
  return Values.toString(value, settings);
}

const tableLiteral = (value: Literal, allowHtml: boolean, settings: Settings) =>
  escapeTable(rawTableLiteral(value, allowHtml, settings));

export function markdownTable(headers: string[], values: Literal[][], settings: Settings): string {
  if (values.length > 0 && headers.length !== values[0]!.length) {
    throw new Error(
      `The number of headers (${headers.length}) must match the number of columns (${values[0]!.length})`,
    );
  }
  const allowHtml = settings.allowHtml ?? true;
  const rows: string[][] = [];
  const maxLengths = headers.map((h) => escapeTable(h).length);
  for (const row of values) {
    const current: string[] = [];
    row.forEach((cell, col) => {
      const text = tableLiteral(cell, allowHtml, settings);
      current.push(text);
      maxLengths[col] = Math.max(maxLengths[col] ?? 0, text.length);
    });
    rows.push(current);
  }
  let table = `| ${headers.map((v, i) => padright(escapeTable(v), " ", maxLengths[i]!)).join(" | ")} |\n`;
  table += `| ${maxLengths.map((i) => padright("", "-", i)).join(" | ")} |\n`;
  for (const row of rows) {
    table += `| ${row.map((v, i) => padright(v, " ", maxLengths[i]!)).join(" | ")} |\n`;
  }
  return table;
}

function markdownListRec(input: Literal, depth: number): string {
  if (Values.isArray(input)) {
    let result = depth === 0 ? "" : "\n";
    for (const value of input) {
      result += "    ".repeat(depth) + "- " + markdownListRec(value, depth) + "\n";
    }
    return result;
  }
  if (Values.isObject(input)) {
    let result = depth === 0 ? "" : "\n";
    for (const [key, value] of Object.entries(input)) {
      result += "    ".repeat(depth) + "- " + Values.toString(key) + ": ";
      result += markdownListRec(value, depth) + "\n";
    }
    return result;
  }
  if (Values.isWidget(input) && Widgets.isListPair(input)) {
    return `${Values.toString(input.key)}: ${markdownListRec(input.value, depth + 1)}`;
  }
  return Values.toString(input);
}

export function markdownList(values: Literal[]): string {
  return markdownListRec(values, 0);
}

export function markdownTaskList(tasks: Grouping<Record<string, any>>, depth = 0): string {
  const items = Array.from(tasks as Iterable<any>);
  if (items.length > 0 && Groupings.isGrouping(items)) {
    let result = "";
    for (const group of items) {
      result += "#".repeat(depth + 1) + " " + Values.toString(group.key) + "\n\n";
      result += markdownTaskList(group.rows as Grouping<Record<string, any>>, depth + 1);
    }
    return result;
  }
  let result = "";
  for (const element of nestItems(items)) {
    const text = String(element.visual ?? element.text ?? "")
      .split("\n")
      .join(" ");
    result += "    ".repeat(depth) + "- ";
    result += element.task ? `[${element.status}] ${text}\n` : `${text}\n`;
    result += markdownTaskList(Array.from(element.children ?? []), depth + 1);
  }
  return result;
}
