/**
 * The AST of Dataview's expression and query languages.
 *
 * Ported from obsidian-dataview (MIT, Copyright (c) 2021 Michael Brenan): src/expression/field.ts,
 * src/query/query.ts, src/data-index/source.ts.
 */
import type { Literal } from "../value";

export type CompareOp = ">" | ">=" | "<=" | "<" | "=" | "!=";
export type ArithmeticOp = "+" | "-" | "*" | "/" | "%" | "&" | "|";
export type BinaryOp = CompareOp | ArithmeticOp;

export type Field =
  | { type: "literal"; value: Literal }
  | { type: "variable"; name: string }
  | { type: "list"; values: Field[] }
  | { type: "object"; values: Record<string, Field> }
  | { type: "binaryop"; left: Field; right: Field; op: BinaryOp }
  | { type: "function"; func: Field; arguments: Field[] }
  | { type: "lambda"; arguments: string[]; value: Field }
  | { type: "index"; object: Field; index: Field }
  | { type: "negated"; child: Field };

export const Fields = {
  variable: (name: string): Field => ({ type: "variable", name }),
  literal: (value: Literal): Field => ({ type: "literal", value }),
  binaryOp: (left: Field, op: BinaryOp, right: Field): Field => ({
    type: "binaryop",
    left,
    op,
    right,
  }),
  index: (object: Field, index: Field): Field => ({ type: "index", object, index }),
  /** `a.b.c` as nested index fields. */
  indexVariable(name: string): Field {
    const [first, ...rest] = name.split(".");
    let result = Fields.variable(first!);
    for (const part of rest) result = Fields.index(result, Fields.literal(part));
    return result;
  },
  lambda: (args: string[], value: Field): Field => ({ type: "lambda", arguments: args, value }),
  func: (func: Field, args: Field[]): Field => ({ type: "function", func, arguments: args }),
  list: (values: Field[]): Field => ({ type: "list", values }),
  object: (values: Record<string, Field>): Field => ({ type: "object", values }),
  negate: (child: Field): Field => ({ type: "negated", child }),
  NULL: { type: "literal", value: null } as Field,
};

/** A query source (`FROM …`), also used by `dv.pages()`. */
export type Source =
  | { type: "tag"; tag: string }
  | { type: "csv"; path: string }
  | { type: "folder"; folder: string }
  | { type: "link"; file: string; direction: "incoming" | "outgoing" }
  | { type: "empty" }
  | { type: "negate"; child: Source }
  | { type: "binaryop"; op: "&" | "|"; left: Source; right: Source };

export type QueryType = "list" | "table" | "task" | "calendar";

export interface NamedField {
  name: string;
  field: Field;
}

export interface QuerySortBy {
  field: Field;
  direction: "ascending" | "descending";
}

export type QueryHeader =
  | { type: "list"; format?: Field; showId: boolean }
  | { type: "table"; fields: NamedField[]; showId: boolean }
  | { type: "task" }
  | { type: "calendar"; field: NamedField };

export type QueryOperation =
  | { type: "where"; clause: Field }
  | { type: "sort"; fields: QuerySortBy[] }
  | { type: "limit"; amount: Field }
  | { type: "flatten"; field: NamedField }
  | { type: "group"; field: NamedField }
  | { type: "extract"; fields: Record<string, Field> }
  /** A FROM after other clauses; Dataview rejects it when the query runs. */
  | { type: "from"; source: Source };

export interface Query {
  header: QueryHeader;
  source: Source;
  operations: QueryOperation[];
}
