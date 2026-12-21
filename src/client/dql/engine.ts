/**
 * Runs DQL queries over the published vault: collects rows from the query's source, applies
 * WHERE / SORT / GROUP BY / FLATTEN / LIMIT, and extracts what the view shows.
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan): src/query/engine.ts
 * and src/data-index/resolver.ts.
 */
import type { DateTime } from "luxon";
import type { QuerySettings } from "../../shared/types";
import { parseCsv } from "../csv";
import { getExtension } from "../normalize";
import { Link, Values, Widgets, type DataObject, type Grouping, type Literal } from "../value";
import type { Vault } from "../vault";
import { Context, type LinkHandler } from "./context";
import { Fields, type Field, type Query, type QueryOperation, type Source } from "./field";
import { Result } from "./result";

/** What the engine needs from the runtime. */
export interface QueryEnvironment {
  vault: Vault;
  settings: QuerySettings;
  /** Fetches a published file (for CSV sources). */
  files: { load(path: string): Promise<string | undefined> };
}

/** A row: an id (page link, CSV row id or group key) and its data. */
export type Datarow = { id: Literal; data: DataObject };

/** What a row's id means: a page, or a group (possibly of groups). */
export type IdentifierMeaning =
  { type: "group"; name: string; on: IdentifierMeaning } | { type: "path" };

export interface CoreExecution {
  data: Datarow[];
  idMeaning: IdentifierMeaning;
  ops: QueryOperation[];
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Links in queries resolve relative to the file the query is in. */
export function defaultLinkHandler(vault: Vault, origin: string): LinkHandler {
  const cache = new Map<string, Record<string, Literal> | null>();
  return {
    resolve(link) {
      const path = vault.resolve(link, origin);
      if (!path) return null;
      if (!cache.has(path)) cache.set(path, (vault.pageData(path) as DataObject) ?? null);
      return cache.get(path)!;
    },
    normalize: (link) => vault.resolve(link, origin) ?? link,
    exists: (link) => vault.resolve(link, origin) !== undefined,
  };
}

/** A context for queries run from `origin`, with `this` set to that page. */
export function queryContext(env: QueryEnvironment, origin: string): Context {
  return new Context(defaultLinkHandler(env.vault, origin), env.settings, {
    this: (env.vault.pageData(origin) as DataObject) ?? {},
  });
}

function sourcePaths(
  env: QueryEnvironment,
  source: Source,
  origin: string,
): Result<Set<string>, string> {
  try {
    return Result.success(env.vault.sourcePaths(source, origin));
  } catch (e) {
    return Result.failure(errorMessage(e));
  }
}

/** Rows for every page (or CSV row) the source matches. */
export async function resolveSource(
  env: QueryEnvironment,
  source: Source,
  origin: string,
): Promise<Result<Datarow[], string>> {
  const paths = sourcePaths(env, source, origin);
  if (!paths.successful) return paths.cast();
  const rows: Datarow[] = [];
  for (const path of paths.value) {
    if (getExtension(path).toLowerCase() === "csv") {
      const text = env.vault.isFile(path) ? await env.files.load(path) : undefined;
      if (text === undefined) return Result.failure(`Could not find CSV file '${path}'.`);
      parseCsv(text).forEach((data, index) => rows.push({ id: `${path}#${index}`, data }));
      continue;
    }
    const data = env.vault.pageData(path);
    if (data) rows.push({ id: Link.file(path), data });
  }
  return Result.success(rows);
}

/** Apply the query's operations to the rows. */
export function executeCore(
  rows: Datarow[],
  context: Context,
  ops: QueryOperation[],
): Result<CoreExecution, string> {
  let idMeaning: IdentifierMeaning = { type: "path" };
  const less = (a: Literal, b: Literal) =>
    Values.isTruthy(context.binaryOps.evaluate("<", a, b, context).orElse(false));
  const greater = (a: Literal, b: Literal) =>
    Values.isTruthy(context.binaryOps.evaluate(">", a, b, context).orElse(false));

  for (const op of ops) {
    const incomingRows = rows.length;
    const errors: { index: number; message: string }[] = [];

    switch (op.type) {
      case "where": {
        const kept: Datarow[] = [];
        rows.forEach((row, index) => {
          const value = context.evaluate(op.clause, row.data);
          if (!value.successful) errors.push({ index, message: value.error });
          else if (Values.isTruthy(value.value)) kept.push(row);
        });
        rows = kept;
        break;
      }
      case "sort": {
        const tagged: { data: Datarow; fields: Literal[] }[] = [];
        outer: for (let index = 0; index < rows.length; index++) {
          const fields: Literal[] = [];
          for (const sort of op.fields) {
            const value = context.evaluate(sort.field, rows[index]!.data);
            if (!value.successful) {
              errors.push({ index, message: value.error });
              continue outer;
            }
            fields.push(value.value);
          }
          tagged.push({ data: rows[index]!, fields });
        }
        tagged.sort((a, b) => {
          for (let index = 0; index < op.fields.length; index++) {
            const factor = op.fields[index]!.direction === "ascending" ? 1 : -1;
            if (less(a.fields[index]!, b.fields[index]!)) return -factor;
            if (greater(a.fields[index]!, b.fields[index]!)) return factor;
          }
          return 0;
        });
        rows = tagged.map((v) => v.data);
        break;
      }
      case "limit": {
        const limit = context.evaluate(op.amount);
        if (!limit.successful)
          return Result.failure("Failed to execute 'limit' statement: " + limit.error);
        if (!Values.isNumber(limit.value)) {
          return Result.failure(
            `Failed to execute 'limit' statement: limit should be a number, but got '${Values.typeOf(
              limit.value,
            )}' (${limit.value})`,
          );
        }
        rows = rows.slice(0, limit.value);
        break;
      }
      case "group": {
        const keyed: { data: Datarow; key: Literal }[] = [];
        rows.forEach((row, index) => {
          const value = context.evaluate(op.field.field, row.data);
          if (!value.successful) errors.push({ index, message: value.error });
          else keyed.push({ data: row, key: value.value });
        });
        keyed.sort((a, b) => (less(a.key, b.key) ? -1 : greater(a.key, b.key) ? 1 : 0));

        const groups: { key: Literal; rows: DataObject[]; [name: string]: Literal }[] = [];
        for (let index = 0; index < keyed.length; index++) {
          const current = keyed[index]!;
          const previous = keyed[index - 1];
          if (
            previous &&
            context.binaryOps.evaluate("=", current.key, previous.key, context).orElse(false)
          ) {
            groups[groups.length - 1]!.rows.push(current.data.data);
          } else {
            groups.push({
              key: current.key,
              rows: [current.data.data],
              [op.field.name]: current.key,
            });
          }
        }
        rows = groups.map((group) => ({ id: group.key, data: group as unknown as DataObject }));
        idMeaning = { type: "group", name: op.field.name, on: idMeaning };
        break;
      }
      case "flatten": {
        const flattened: Datarow[] = [];
        rows.forEach((row, index) => {
          const value = context.evaluate(op.field.field, row.data);
          if (!value.successful) {
            errors.push({ index, message: value.error });
            return;
          }
          const points = Values.isArray(value.value) ? Array.from(value.value) : [value.value];
          for (const point of points) {
            const copy = Values.deepCopy(row);
            copy.data[op.field.name] = point;
            flattened.push(copy);
          }
        });
        rows = flattened;
        if (idMeaning.type === "group" && idMeaning.name === op.field.name)
          idMeaning = idMeaning.on;
        break;
      }
      case "from":
        return Result.failure(
          "Unrecognized query operation 'from' (FROM must come directly after the query type)",
        );
      default:
        return Result.failure(`Unrecognized query operation '${op.type}'`);
    }

    if (errors.length >= incomingRows && incomingRows > 0) {
      return Result.failure(
        `Every row during operation '${op.type}' failed with an error; first ${Math.min(
          3,
          errors.length,
        )}:\n\n` +
          errors
            .slice(0, 3)
            .map((d) => "- " + d.message)
            .join("\n"),
      );
    }
  }

  return Result.success({ data: rows, idMeaning, ops });
}

/** `executeCore`, then evaluate `fields` for every remaining row. */
export function executeCoreExtract(
  rows: Datarow[],
  context: Context,
  ops: QueryOperation[],
  fields: Record<string, Field>,
): Result<CoreExecution, string> {
  const internal = executeCore(rows, context, ops);
  if (!internal.successful) return internal;
  const core = internal.value;
  const errors: { index: number; message: string }[] = [];
  const result: Datarow[] = [];

  outer: for (let index = 0; index < core.data.length; index++) {
    const page: Datarow = { id: core.data[index]!.id, data: {} };
    for (const [name, field] of Object.entries(fields)) {
      const value = context.evaluate(field, core.data[index]!.data);
      if (!value.successful) {
        errors.push({ index, message: value.error });
        continue outer;
      }
      page.data[name] = value.value;
    }
    result.push(page);
  }

  if (errors.length >= core.data.length && core.data.length > 0) {
    return Result.failure(
      `Every row during final data extraction failed with an error; first ${Math.min(
        3,
        errors.length,
      )}:\n\n` +
        errors
          .slice(0, 3)
          .map((d) => "- " + d.message)
          .join("\n"),
    );
  }

  return Result.success({
    data: result,
    idMeaning: core.idMeaning,
    ops: core.ops.concat([{ type: "extract", fields }]),
  });
}

export interface ListExecution {
  core: CoreExecution;
  data: Literal[];
  primaryMeaning: IdentifierMeaning;
}

export async function executeList(
  query: Query,
  env: QueryEnvironment,
  origin: string,
): Promise<Result<ListExecution, string>> {
  if (query.header.type !== "list") return Result.failure("Not a LIST query");
  const header = query.header;
  const rows = await resolveSource(env, query.source, origin);
  if (!rows.successful) return rows.cast();

  const fields: Record<string, Field> = header.format ? { target: header.format } : {};
  return executeCoreExtract(rows.value, queryContext(env, origin), query.operations, fields).map(
    (core) => {
      let data: Literal[];
      if (header.showId && header.format) {
        data = core.data.map((p) => Widgets.listPair(p.id, p.data.target ?? null));
      } else if (header.format) {
        data = core.data.map((p) => p.data.target ?? null);
      } else {
        data = core.data.map((p) => p.id);
      }
      return { core, data, primaryMeaning: core.idMeaning };
    },
  );
}

export interface TableExecution {
  core: CoreExecution;
  names: string[];
  data: Literal[][];
  idMeaning: IdentifierMeaning;
}

export async function executeTable(
  query: Query,
  env: QueryEnvironment,
  origin: string,
): Promise<Result<TableExecution, string>> {
  if (query.header.type !== "table") return Result.failure("Not a TABLE query");
  const header = query.header;
  const rows = await resolveSource(env, query.source, origin);
  if (!rows.successful) return rows.cast();

  const fields: Record<string, Field> = {};
  for (const field of header.fields) fields[field.name] = field.field;

  return executeCoreExtract(rows.value, queryContext(env, origin), query.operations, fields).map(
    (core) => {
      const columns = header.fields.map((f) => f.name);
      if (header.showId) {
        const idName =
          core.idMeaning.type === "group" ? core.idMeaning.name : env.settings.tableIdColumnName;
        return {
          core,
          names: [idName, ...columns],
          data: core.data.map((p) => [p.id, ...columns.map((name) => p.data[name]!)]),
          idMeaning: core.idMeaning,
        };
      }
      return {
        core,
        names: columns,
        data: core.data.map((p) => columns.map((name) => p.data[name]!)),
        idMeaning: core.idMeaning,
      };
    },
  );
}

export interface TaskExecution {
  core: CoreExecution;
  tasks: Grouping<DataObject>;
}

function extractTaskGroupings(id: IdentifierMeaning, rows: DataObject[]): Grouping<DataObject> {
  if (id.type === "path") return rows;
  return rows.map((r) => ({
    key: r[id.name] ?? null,
    rows: extractTaskGroupings(id.on, r.rows as DataObject[]),
  }));
}

export async function executeTask(
  query: Query,
  env: QueryEnvironment,
  origin: string,
): Promise<Result<TaskExecution, string>> {
  const paths = sourcePaths(env, query.source, origin);
  if (!paths.successful) return paths.cast();

  const rows: Datarow[] = [];
  for (const path of paths.value) {
    const page = env.vault.pageData(path);
    if (!page) continue;
    for (const task of page.file.tasks as DataObject[]) {
      const copy = Values.deepCopy(task);
      for (const [key, value] of Object.entries(page)) {
        if (key in copy) continue;
        copy[key] = value;
      }
      rows.push({ id: `${path}#${task.line}`, data: copy });
    }
  }

  return executeCore(rows, queryContext(env, origin), query.operations).map((core) => ({
    core,
    tasks: extractTaskGroupings(
      core.idMeaning,
      core.data.map((r) => r.data),
    ),
  }));
}

export interface CalendarExecution {
  core: CoreExecution;
  data: { date: DateTime; link: Link }[];
}

export async function executeCalendar(
  query: Query,
  env: QueryEnvironment,
  origin: string,
): Promise<Result<CalendarExecution, string>> {
  if (query.header.type !== "calendar") return Result.failure("Not a CALENDAR query");
  const rows = await resolveSource(env, query.source, origin);
  if (!rows.successful) return rows.cast();

  const fields: Record<string, Field> = {
    target: query.header.field.field,
    link: Fields.indexVariable("file.link"),
  };
  return executeCoreExtract(rows.value, queryContext(env, origin), query.operations, fields).map(
    (core) => ({
      core,
      data: core.data.map((p) => ({ date: p.data.target as DateTime, link: p.data.link as Link })),
    }),
  );
}

/** Evaluate an inline `= expression` in the context of its page. */
export function executeInline(
  field: Field,
  env: QueryEnvironment,
  origin: string,
): Result<Literal, string> {
  return queryContext(env, origin).evaluate(field);
}
