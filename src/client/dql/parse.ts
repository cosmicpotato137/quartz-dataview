/**
 * Parser for Dataview's query language (DQL): expressions, sources and full queries.
 *
 * Follows obsidian-dataview's parsimmon grammar (MIT, Copyright (c) 2021 Michael Brenan):
 * src/expression/parse.ts and src/query/parse.ts. It is a hand-written backtracking parser with
 * the same alternatives, in the same order, so queries parse (and fail) the way they do in
 * Obsidian. Deliberate leniencies: keywords such as `true`/`null` must end at a word boundary,
 * surrounding whitespace is allowed, and `GROUP BY` may contain any whitespace.
 */
import { EMOJI } from "../normalize";
import {
  DATE_SHORTHANDS,
  TAG_CHARS,
  parseDatePrefix,
  parseDurationPrefix,
  parseInnerLink,
} from "../parse";
import type { Link, Literal } from "../value";
import {
  Fields,
  type BinaryOp,
  type Field,
  type NamedField,
  type Query,
  type QueryHeader,
  type QueryOperation,
  type QuerySortBy,
  type Source,
} from "./field";
import { Result } from "./result";

/** Identifiers that cannot be variables (use `row.from` to read such a field). */
export const KEYWORDS = ["FROM", "WHERE", "LIMIT", "GROUP", "FLATTEN"];

type Parsed<T> = { value: T; pos: number } | null;

const sticky = (source: string, flags = "") => new RegExp(source, flags + "y");

const WS = /\s*/y;
const WS1 = /\s+/y;
const IDENTIFIER = sticky(`(?:\\p{Letter}|${EMOJI})(?:[0-9\\p{Letter}_-]|${EMOJI})*`, "u");
const NUMBER = /-?[0-9]+(\.[0-9]+)?/y;
const BOOL = /(true|false|True|False)(?![0-9\p{Letter}_-])/uy;
const NULL = /null(?![0-9\p{Letter}_-])/uy;
const LINK = /\[\[([^[\]]*?)\]\]/uy;
const TAG = sticky(`#${TAG_CHARS}*`, "u");
const OP_BOOLEAN = /and|or|&|\|/iy;
const OP_COMPARE = />=|<=|!=|>|<|=/y;
const OP_PLUS_MINUS = /\+|-/y;
const OP_MUL_DIV = /\*|\/|%/y;
const QUERY_TYPE = /TABLE|LIST|TASK|CALENDAR/iy;
const WITHOUT_ID = /WITHOUT\s+ID/iy;
const AS = /AS/iy;
const SORT_DIRECTION = /ASCENDING|DESCENDING|ASC|DESC/iy;
const SHORTHANDS = Object.keys(DATE_SHORTHANDS).sort((a, b) => b.length - a.length);

const CLAUSE_KEYWORDS = {
  from: /FROM/iy,
  where: /WHERE/iy,
  sort: /SORT/iy,
  limit: /LIMIT/iy,
  group: /GROUP\s+BY/iy,
  flatten: /FLATTEN/iy,
};

/** The parser; `parseQuery`, `parseField` and `parseSource` are the entry points. */
export class DqlParser {
  /** Furthest position a parser failed at, and what was expected there (for error messages). */
  private furthest = -1;
  private expected = new Set<string>();

  constructor(private readonly input: string) {}

  // ------------------------------------------------------------------------------- primitives

  private fail(pos: number, what: string): null {
    if (pos > this.furthest) {
      this.furthest = pos;
      this.expected = new Set([what]);
    } else if (pos === this.furthest) {
      this.expected.add(what);
    }
    return null;
  }

  private match(pos: number, re: RegExp, what: string): Parsed<RegExpExecArray> {
    re.lastIndex = pos;
    const m = re.exec(this.input);
    if (!m) return this.fail(pos, what);
    return { value: m, pos: pos + m[0].length };
  }

  private str(pos: number, text: string): number | null {
    if (this.input.startsWith(text, pos)) return pos + text.length;
    this.fail(pos, `'${text}'`);
    return null;
  }

  /** Optional whitespace. */
  private ws(pos: number): number {
    WS.lastIndex = pos;
    WS.exec(this.input);
    return WS.lastIndex;
  }

  /** Required whitespace. */
  private ws1(pos: number): number | null {
    return this.match(pos, WS1, "whitespace")?.pos ?? null;
  }

  /** `,` with optional whitespace around it. */
  private comma(pos: number): number | null {
    const at = this.str(this.ws(pos), ",");
    return at === null ? null : this.ws(at);
  }

  /** `item (sep item)*`, possibly empty. */
  private sepBy<T>(pos: number, item: (p: number) => Parsed<T>, atLeastOne = false): Parsed<T[]> {
    const first = item(pos);
    if (!first) return atLeastOne ? null : { value: [], pos };
    const values = [first.value];
    let at = first.pos;
    for (;;) {
      const sep = this.comma(at);
      if (sep === null) break;
      const next = item(sep);
      if (!next) break;
      values.push(next.value);
      at = next.pos;
    }
    return { value: values, pos: at };
  }

  /** A left-associative chain of `child (op child)*`. */
  private binary(
    pos: number,
    child: (p: number) => Parsed<Field>,
    op: RegExp,
    what: string,
    mapOp: (op: string) => BinaryOp = (o) => o as BinaryOp,
  ): Parsed<Field> {
    const first = child(pos);
    if (!first) return null;
    let node = first.value;
    let at = first.pos;
    for (;;) {
      const sep = this.match(this.ws(at), op, what);
      if (!sep) break;
      const right = child(this.ws(sep.pos));
      if (!right) break;
      node = Fields.binaryOp(node, mapOp(sep.value[0]), right.value);
      at = right.pos;
    }
    return { value: node, pos: at };
  }

  // ------------------------------------------------------------------------------- atoms

  string(pos: number): Parsed<string> {
    if (this.input[pos] !== '"') return this.fail(pos, "string");
    let out = "";
    for (let i = pos + 1; i < this.input.length; i++) {
      const ch = this.input[i]!;
      if (ch === "\\") {
        if (i + 1 >= this.input.length) break;
        const escaped = this.input[++i]!;
        out += escaped === '"' || escaped === "\\" ? escaped : "\\" + escaped;
      } else if (ch === '"') {
        return { value: out, pos: i + 1 };
      } else {
        out += ch;
      }
    }
    return this.fail(this.input.length, "'\"'");
  }

  identifier(pos: number): Parsed<string> {
    const m = this.match(pos, IDENTIFIER, "variable identifier");
    return m && { value: m.value[0], pos: m.pos };
  }

  link(pos: number): Parsed<Link> {
    const m = this.match(pos, LINK, "file link");
    return m && { value: parseInnerLink(m.value[1]!), pos: m.pos };
  }

  tag(pos: number): Parsed<string> {
    const m = this.match(pos, TAG, "tag ('#hello/stuff')");
    return m && { value: m.value[0], pos: m.pos };
  }

  datePlus(pos: number): Parsed<Literal> {
    for (const name of SHORTHANDS) {
      if (this.input.startsWith(name, pos)) {
        return { value: DATE_SHORTHANDS[name]!(), pos: pos + name.length };
      }
    }
    const date = parseDatePrefix(this.input.substring(pos));
    if (!date) return this.fail(pos, "date in format YYYY-MM[-DDTHH-MM-SS.MS] or in shorthand");
    return { value: date.value, pos: pos + date.length };
  }

  duration(pos: number): Parsed<Literal> {
    const dur = parseDurationPrefix(this.input.substring(pos));
    if (!dur) return this.fail(pos, "duration like 4hr2min");
    return { value: dur.value, pos: pos + dur.length };
  }

  /** `date(…)` / `dur(…)` literals. */
  private wrappedLiteral(
    pos: number,
    prefix: string,
    inner: (p: number) => Parsed<Literal>,
  ): Parsed<Field> {
    const open = this.str(pos, prefix);
    if (open === null) return null;
    const value = inner(this.ws(open));
    if (!value) return null;
    const close = this.str(this.ws(value.pos), ")");
    return close === null ? null : { value: Fields.literal(value.value), pos: close };
  }

  // ------------------------------------------------------------------------------- fields

  field = (pos: number): Parsed<Field> =>
    this.binary(pos, this.compareField, OP_BOOLEAN, "'and' or 'or'", (op) => {
      const lower = op.toLowerCase();
      return lower === "and" ? "&" : lower === "or" ? "|" : (op as BinaryOp);
    });

  private compareField = (pos: number): Parsed<Field> =>
    this.binary(pos, this.plusMinusField, OP_COMPARE, "'>=' or '<=' or '!=' or '=' or '>' or '<'");

  private plusMinusField = (pos: number): Parsed<Field> =>
    this.binary(pos, this.mulDivField, OP_PLUS_MINUS, "'+' or '-'");

  private mulDivField = (pos: number): Parsed<Field> =>
    this.binary(pos, this.indexField, OP_MUL_DIV, "'*' or '/' or '%'");

  /** An atom followed by `.field`, `[index]` and `(call)` postfixes. */
  private indexField = (pos: number): Parsed<Field> => {
    const atom = this.atomField(pos);
    if (!atom) return null;
    let node = atom.value;
    let at = atom.pos;
    for (;;) {
      const c = this.input[at];
      if (c === ".") {
        const ident = this.identifier(at + 1);
        if (!ident) break;
        node = Fields.index(node, Fields.literal(ident.value));
        at = ident.pos;
      } else if (c === "[") {
        const index = this.field(this.ws(at + 1));
        if (!index) break;
        const close = this.str(this.ws(index.pos), "]");
        if (close === null) break;
        node = Fields.index(node, index.value);
        at = close;
      } else if (c === "(") {
        const args = this.sepBy(this.ws(at + 1), this.field);
        if (!args) break;
        const close = this.str(this.ws(args.pos), ")");
        if (close === null) break;
        node = Fields.func(node, args.value);
        at = close;
      } else {
        this.fail(at, "'.', '[' or '('");
        break;
      }
    }
    return { value: node, pos: at };
  };

  private atomField(pos: number): Parsed<Field> {
    return (
      this.embedLinkField(pos) ??
      this.negatedField(pos) ??
      this.listField(pos) ??
      this.objectField(pos) ??
      this.lambdaField(pos) ??
      this.parensField(pos) ??
      this.literalMatch(
        pos,
        BOOL,
        "boolean ('true' or 'false')",
        (m) => m[1]!.toLowerCase() === "true",
      ) ??
      this.literalMatch(pos, NUMBER, "number", (m) => Number.parseFloat(m[0])) ??
      this.stringField(pos) ??
      this.wrappedLiteral(pos, "date(", (p) => this.datePlus(p)) ??
      this.wrappedLiteral(pos, "dur(", (p) => this.duration(p)) ??
      this.literalMatch(pos, NULL, "null", () => null) ??
      this.variableField(pos)
    );
  }

  private literalMatch(
    pos: number,
    re: RegExp,
    what: string,
    value: (m: RegExpExecArray) => Literal,
  ): Parsed<Field> {
    const m = this.match(pos, re, what);
    return m && { value: Fields.literal(value(m.value)), pos: m.pos };
  }

  private embedLinkField(pos: number): Parsed<Field> {
    const embed = this.input[pos] === "!";
    const link = this.link(embed ? pos + 1 : pos);
    if (!link) return null;
    if (embed) link.value.embed = true;
    return { value: Fields.literal(link.value), pos: link.pos };
  }

  private negatedField(pos: number): Parsed<Field> {
    const at = this.str(pos, "!");
    if (at === null) return null;
    const child = this.indexField(at);
    return child && { value: Fields.negate(child.value), pos: child.pos };
  }

  private listField(pos: number): Parsed<Field> {
    const open = this.str(pos, "[");
    if (open === null) return null;
    const values = this.sepBy(this.ws(open), this.field);
    if (!values) return null;
    const close = this.str(this.ws(values.pos), "]");
    return close === null ? null : { value: Fields.list(values.value), pos: close };
  }

  private objectField(pos: number): Parsed<Field> {
    const open = this.str(pos, "{");
    if (open === null) return null;
    const entry = (p: number): Parsed<[string, Field]> => {
      const name = this.identifier(p) ?? this.string(p);
      if (!name) return null;
      const colon = this.str(this.ws(name.pos), ":");
      if (colon === null) return null;
      const value = this.field(this.ws(colon));
      return value && { value: [name.value, value.value], pos: value.pos };
    };
    const entries = this.sepBy(this.ws(open), entry);
    if (!entries) return null;
    const close = this.str(this.ws(entries.pos), "}");
    if (close === null) return null;
    const values: Record<string, Field> = {};
    for (const [name, value] of entries.value) values[name] = value;
    return { value: Fields.object(values), pos: close };
  }

  private lambdaField(pos: number): Parsed<Field> {
    const open = this.str(this.ws(pos), "(");
    if (open === null) return null;
    const args = this.sepBy(this.ws(open), (p) => this.identifier(p));
    if (!args) return null;
    const close = this.str(this.ws(args.pos), ")");
    if (close === null) return null;
    const arrow = this.str(this.ws(close), "=>");
    if (arrow === null) return null;
    const body = this.field(this.ws(arrow));
    return body && { value: Fields.lambda(args.value, body.value), pos: body.pos };
  }

  private parensField(pos: number): Parsed<Field> {
    const open = this.str(pos, "(");
    if (open === null) return null;
    const inner = this.field(this.ws(open));
    if (!inner) return null;
    const close = this.str(this.ws(inner.pos), ")");
    return close === null ? null : { value: inner.value, pos: close };
  }

  private stringField(pos: number): Parsed<Field> {
    const s = this.string(pos);
    return s && { value: Fields.literal(s.value), pos: s.pos };
  }

  private variableField(pos: number): Parsed<Field> {
    const ident = this.identifier(pos);
    if (!ident) return null;
    if (KEYWORDS.includes(ident.value.toUpperCase())) {
      return this.fail(pos, "variable (not a keyword: " + KEYWORDS.join(", ") + ")");
    }
    return { value: Fields.variable(ident.value), pos: ident.pos };
  }

  // ------------------------------------------------------------------------------- sources

  source = (pos: number): Parsed<Source> => {
    const first = this.atomSource(pos);
    if (!first) return null;
    let node = first.value;
    let at = first.pos;
    for (;;) {
      const op = this.match(this.ws(at), OP_BOOLEAN, "'and' or 'or'");
      if (!op) break;
      const right = this.atomSource(this.ws(op.pos));
      if (!right) break;
      const name = op.value[0].toLowerCase();
      node = {
        type: "binaryop",
        op: name === "and" || name === "&" ? "&" : "|",
        left: node,
        right: right.value,
      };
      at = right.pos;
    }
    return { value: node, pos: at };
  };

  private atomSource(pos: number): Parsed<Source> {
    const c = this.input[pos];
    if (c === "(") {
      const inner = this.source(this.ws(pos + 1));
      if (inner) {
        const close = this.str(this.ws(inner.pos), ")");
        if (close !== null) return { value: inner.value, pos: close };
      }
    }
    if (c === "-" || c === "!") {
      const child = this.atomSource(pos + 1);
      if (child) return { value: { type: "negate", child: child.value }, pos: child.pos };
    }
    for (const [prefix, direction] of [
      ["outgoing(", "outgoing"],
      ["[[", "incoming"],
    ] as const) {
      if (!this.input.startsWith(prefix, pos)) continue;
      const start = direction === "outgoing" ? this.ws(pos + prefix.length) : pos;
      const link = this.link(start);
      if (!link) continue;
      let end = link.pos;
      if (direction === "outgoing") {
        const close = this.str(this.ws(end), ")");
        if (close === null) continue;
        end = close;
      }
      return { value: { type: "link", file: link.value.path, direction }, pos: end };
    }
    if (c === '"') {
      const folder = this.string(pos);
      if (folder) return { value: { type: "folder", folder: folder.value }, pos: folder.pos };
    }
    if (c === "#") {
      const tag = this.tag(pos);
      if (tag) return { value: { type: "tag", tag: tag.value }, pos: tag.pos };
    }
    if (this.input.startsWith("csv(", pos)) {
      const path = this.string(this.ws(pos + 4));
      if (path) {
        const close = this.str(this.ws(path.pos), ")");
        if (close !== null) return { value: { type: "csv", path: path.value }, pos: close };
      }
    }
    return this.fail(pos, "a tag, folder, link or csv source");
  }

  // ------------------------------------------------------------------------------- queries

  /** Whitespace and `// comments`. */
  private wsc(pos: number): number {
    for (;;) {
      const at = this.ws(pos);
      if (!this.input.startsWith("//", at)) return at;
      const end = this.input.indexOf("\n", at);
      pos = end < 0 ? this.input.length : end;
    }
  }

  namedField(pos: number): Parsed<NamedField> {
    const field = this.field(pos);
    if (!field) return null;
    // `<field> AS <name>`
    const ws = this.ws1(field.pos);
    if (ws !== null) {
      const as = this.match(ws, AS, "'AS'");
      const ws2 = as && this.ws1(as.pos);
      const name =
        ws2 === null || ws2 === undefined ? null : (this.identifier(ws2) ?? this.string(ws2));
      if (name) return { value: { name: name.value, field: field.value }, pos: name.pos };
    }
    const raw = this.input.substring(pos, field.pos);
    const name = raw
      .split(/[\r\n]+/)
      .map((t) => t.trim())
      .join("");
    return { value: { name, field: field.value }, pos: field.pos };
  }

  sortField(pos: number): Parsed<QuerySortBy> {
    const field = this.field(pos);
    if (!field) return null;
    const at = this.ws(field.pos);
    const dir = this.match(at, SORT_DIRECTION, "'ASC' or 'DESC'");
    const word = dir?.value[0].toLowerCase();
    return {
      value: {
        field: field.value,
        direction: word === "desc" || word === "descending" ? "descending" : "ascending",
      },
      pos: dir ? dir.pos : at,
    };
  }

  header(pos: number): Parsed<QueryHeader> {
    const type = this.match(pos, QUERY_TYPE, "query type ('TABLE', 'LIST', 'TASK', or 'CALENDAR')");
    if (!type) return null;
    const kind = type.value[0].toLowerCase();
    let at = type.pos;
    if (kind === "task") return { value: { type: "task" }, pos: at };

    if (kind === "calendar") {
      const ws = this.ws1(at);
      const field = ws === null ? null : this.namedField(ws);
      return field && { value: { type: "calendar", field: field.value }, pos: field.pos };
    }

    if (at === this.input.length) {
      return {
        value:
          kind === "table"
            ? { type: "table", fields: [], showId: true }
            : { type: "list", showId: true },
        pos: at,
      };
    }
    const ws = this.ws1(at);
    if (ws === null) return null;
    at = ws;
    let showId = true;
    const without = this.match(at, WITHOUT_ID, "'WITHOUT ID'");
    if (without) {
      showId = false;
      at = this.ws(without.pos);
    }
    if (kind === "table") {
      const fields = this.sepBy(at, (p) => this.namedField(p))!;
      return { value: { type: "table", fields: fields.value, showId }, pos: fields.pos };
    }
    const format = this.field(at);
    return {
      value: { type: "list", format: format?.value, showId },
      pos: format ? format.pos : at,
    };
  }

  private clause(pos: number): Parsed<QueryOperation | { type: "fromClause"; source: Source }> {
    const keyword = (re: RegExp, what: string) => {
      const m = this.match(pos, re, what);
      return m ? this.ws1(m.pos) : null;
    };
    let at: number | null;
    if ((at = keyword(CLAUSE_KEYWORDS.from, "FROM <source>")) !== null) {
      const source = this.source(at);
      if (source) return { value: { type: "fromClause", source: source.value }, pos: source.pos };
    }
    if ((at = keyword(CLAUSE_KEYWORDS.where, "WHERE <expression>")) !== null) {
      const clause = this.field(at);
      if (clause) return { value: { type: "where", clause: clause.value }, pos: clause.pos };
    }
    if ((at = keyword(CLAUSE_KEYWORDS.sort, "SORT field [ASC/DESC]")) !== null) {
      const fields = this.sepBy(at, (p) => this.sortField(p), true);
      if (fields) return { value: { type: "sort", fields: fields.value }, pos: fields.pos };
    }
    if ((at = keyword(CLAUSE_KEYWORDS.limit, "LIMIT <value>")) !== null) {
      const amount = this.field(at);
      if (amount) return { value: { type: "limit", amount: amount.value }, pos: amount.pos };
    }
    if ((at = keyword(CLAUSE_KEYWORDS.group, "GROUP BY <value> [AS <name>]")) !== null) {
      const field = this.namedField(at);
      if (field) return { value: { type: "group", field: field.value }, pos: field.pos };
    }
    if ((at = keyword(CLAUSE_KEYWORDS.flatten, "FLATTEN <value> [AS <name>]")) !== null) {
      const field = this.namedField(at);
      if (field) return { value: { type: "flatten", field: field.value }, pos: field.pos };
    }
    return null;
  }

  query(): Query | null {
    const header = this.header(this.wsc(0));
    if (!header) return null;
    let at = this.wsc(header.pos);
    let source: Source = { type: "folder", folder: "" };
    const operations: QueryOperation[] = [];
    let first = true;
    for (;;) {
      const clause = this.clause(at);
      if (!clause) break;
      if (clause.value.type === "fromClause") {
        if (first) source = clause.value.source;
        else operations.push({ type: "from", source: clause.value.source });
      } else {
        operations.push(clause.value);
      }
      first = false;
      at = this.wsc(clause.pos);
    }
    if (at < this.input.length) return this.fail(at, "a clause (FROM, WHERE, SORT, …) or EOF");
    return { header: header.value, source, operations };
  }

  /** Parse the whole input (ignoring surrounding whitespace) with `parser`. */
  whole<T>(parser: (pos: number) => Parsed<T>): T | null {
    const result = parser(this.ws(0));
    if (!result) return null;
    const end = this.ws(result.pos);
    if (end < this.input.length) return this.fail(end, "EOF");
    return result.value;
  }

  /** A parsimmon-style description of where parsing failed. */
  error(): string {
    const pos = Math.max(0, this.furthest);
    const before = this.input.substring(0, pos);
    const line = before.split("\n").length;
    const column = pos - before.lastIndexOf("\n");
    const text = this.input.split("\n")[line - 1] ?? "";
    const gutter = `${line} | `;
    const expected = [...this.expected].sort();
    return (
      `PARSING FAILED at line ${line}, column ${column}:\n\n` +
      `> ${gutter}${text}\n` +
      `  ${" ".repeat(gutter.length + column - 1)}^\n\n` +
      (expected.length === 1
        ? `Expected: ${expected[0]}`
        : `Expected one of the following:\n\n${expected.join(", ")}`)
    );
  }
}

/** Parse a full DQL query. */
export function parseQuery(text: string): Result<Query, string> {
  const parser = new DqlParser(text);
  const query = parser.query();
  return query ? Result.success(query) : Result.failure(parser.error());
}

/** Parse an expression such as `file.name + " (" + rating + ")"`. */
export function parseField(text: string): Result<Field, string> {
  const parser = new DqlParser(text);
  const field = parser.whole(parser.field);
  return field ? Result.success(field) : Result.failure(parser.error());
}

/** Parse a query source such as `#tag and -"Archive"`; throws on invalid input. */
export function parseSource(text: string): Source {
  const parser = new DqlParser(text);
  const source = parser.whole(parser.source);
  if (!source) throw new Error(parser.error());
  return source;
}
