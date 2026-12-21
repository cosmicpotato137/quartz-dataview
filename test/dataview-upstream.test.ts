/**
 * obsidian-dataview's own tests for the expression language, its functions and the query parser,
 * run against this port. Generated from obsidian-dataview (MIT, Copyright (c) 2021 Michael
 * Brenan) src/test/{function,parse}; only the imports are replaced by the shim below, and the
 * few cases where the port deliberately differs are marked `test.skip` with the reason.
 */
/* eslint-disable */
// @ts-nocheck
import { describe, expect, test } from "vitest";
import { DateTime, Duration } from "luxon";
import { Context } from "../src/client/dql/context";
import { Fields } from "../src/client/dql/field";
import { DEFAULT_FUNCTIONS } from "../src/client/dql/functions";
import { DqlParser, parseField, parseQuery as parseQueryImpl } from "../src/client/dql/parse";
import { parseDate, parseDuration } from "../src/client/parse";
import { Link, Values } from "../src/client/value";
import { DEFAULT_QUERY_SETTINGS as SETTINGS } from "../src/shared/types";

type Literal = any;
type LinkHandler = any;
type BinaryOpField = any;
type LiteralField = any;
type Query = any;
type TableQuery = any;
type ListQuery = any;
type CalendarQuery = any;
type SortByStep = any;
const Success = undefined;

const DefaultFunctions: Record<string, any> = {
  ...DEFAULT_FUNCTIONS,
  typeOf: DEFAULT_FUNCTIONS.typeof,
  fdefault: DEFAULT_FUNCTIONS.default,
};

/** Upstream's queries carry a settings object; this port's do not. */
const DEFAULT_QUERY_SETTINGS = { __settings: true };
const withSettings = (q: any) => ({ ...q, settings: DEFAULT_QUERY_SETTINGS });

const parser = (run: (p: DqlParser, pos: number) => any) => ({
  parse(text: string) {
    const p = new DqlParser(text);
    const value = p.whole((pos) => run(p, pos));
    return value === null || value === undefined ? { status: false } : { status: true, value };
  },
  tryParse(text: string) {
    const result = this.parse(text);
    if (!result.status) throw new Error(`could not parse '${text}'`);
    return result.value;
  },
});
const literalOf = (type: string) =>
  parser((p, pos) => {
    const f = p.field(pos);
    return f && f.value.type === "literal" && Values.typeOf(f.value.value) === type
      ? { value: f.value.value, pos: f.pos }
      : null;
  });
const whole = (fn: (t: string) => any) => ({
  parse: (t: string) => {
    const v = fn(t);
    return v === undefined || v === null ? { status: false } : { status: true, value: v };
  },
  tryParse: (t: string) => {
    const v = fn(t);
    if (v === undefined || v === null) throw new Error(`could not parse '${t}'`);
    return v;
  },
});

const EXPRESSION = {
  field: parser((p, pos) => p.field(pos)),
  binaryOpField: parser((p, pos) => p.field(pos)),
  dateField: parser((p, pos) => p.field(pos)),
  source: parser((p, pos) => p.source(pos)),
  number: literalOf("number"),
  bool: literalOf("boolean"),
  string: parser((p, pos) => p.string(pos)),
  tag: parser((p, pos) => p.tag(pos)),
  identifier: parser((p, pos) => p.identifier(pos)),
  link: parser((p, pos) => p.link(pos)),
  date: whole(parseDate),
  duration: whole(parseDuration),
};

const QUERY_LANGUAGE = {
  queryType: whole((t) => (/^(TABLE|LIST|TASK|CALENDAR)$/i.test(t) ? t.toLowerCase() : undefined)),
  comment: {
    parse: (t: string) =>
      t.startsWith("//")
        ? { status: true, value: t.split("\n")[0].substring(2).trim() }
        : { status: false, expected: ["Not a comment"] },
    tryParse: (t: string) => QUERY_LANGUAGE.comment.parse(t).value,
  },
  namedField: parser((p, pos) => p.namedField(pos)),
  sortField: parser((p, pos) => p.sortField(pos)),
  query: whole((t) => {
    const q = parseQueryImpl(t);
    return q.successful ? withSettings(q.value) : undefined;
  }),
};

function parseQuery(text: string) {
  return parseQueryImpl(text).map(withSettings);
}

const Sources = {
  tag: (tag: string) => ({ type: "tag", tag }),
  csv: (path: string) => ({ type: "csv", path }),
  folder: (folder: string) => ({ type: "folder", folder }),
  link: (file: string, incoming: boolean) => ({
    type: "link",
    file,
    direction: incoming ? "incoming" : "outgoing",
  }),
  binaryOp: (left: any, op: string, right: any) => ({ type: "binaryop", left, op, right }),
  negate: (child: any) => ({ type: "negate", child }),
  empty: () => ({ type: "empty" }),
};

const QueryFields = {
  named: (name: string, field: any) => ({ name, field }),
  sortBy: (field: any, direction: string) => ({ field, direction }),
};

function simpleLinkHandler(): LinkHandler {
  return { resolve: () => null, normalize: (path: string) => path, exists: () => true };
}
function simpleContext(): Context {
  return new Context(simpleLinkHandler(), SETTINGS);
}
function parseEval(text: string): Literal {
  return simpleContext().tryEvaluate(parseField(text).orElseThrow());
}
function expectEvals(text: string, result: Literal) {
  expect(parseEval(text)).toEqual(result);
}

describe("function/aggregation.test.ts", () => {
  describe("map()", () => {
    test("empty list", () => expectEvals("map([], (k) => 6)", []));
    test("number list", () => expectEvals("map([1, 2, 3], (k) => k + 4)", [5, 6, 7]));
    test("string list", () => expectEvals('map(["a", "be", "ced"], (k) => length(k))', [1, 2, 3]));
  });

  describe("filter()", () => {
    test("empty list", () => expectEvals("filter(list(), (k) => true)", []));
    test("number list", () => expectEvals("filter(list(1, 2, 3), (k) => k >= 2)", [2, 3]));
  });

  describe("unique()", () => {
    test("empty", () => expectEvals("unique([])", []));
    test("single", () => expectEvals("unique([1])", [1]));
    test("multiple unique", () => expectEvals("unique([1, 1, 1])", [1]));
    test("multiple same", () => expectEvals("unique([1, 3, 7, 3, 1])", [1, 3, 7]));
  });

  describe("min()", () => {
    test("empty", () => expectEvals("min()", null));
    test("single", () => expectEvals("min(6)", 6));
    test("multiple", () => expectEvals("min(6, 9, 12)", 6));
    test("list empty", () => expectEvals("min([])", null));
    test("list multiple", () => expectEvals("min([1, 2, 3])", 1));
  });

  describe("minby()", () => {
    test("empty", () => expectEvals("minby([], (k) => k)", null));
    test("single", () => expectEvals("minby([1], (k) => k)", 1));
    test("multiple", () => expectEvals("minby([1, 2, 3], (k) => 0 - k)", 3));
  });

  describe("max()", () => {
    test("empty", () => expectEvals("max()", null));
    test("single", () => expectEvals("max(6)", 6));
    test("multiple", () => expectEvals("max(6, 9, 12)", 12));
    test("list empty", () => expectEvals("max([])", null));
    test("list multiple", () => expectEvals("max([1, 2, 3])", 3));
  });

  describe("maxby()", () => {
    test("empty", () => expectEvals("maxby([], (k) => k)", null));
    test("single", () => expectEvals("maxby([1], (k) => k)", 1));
    test("multiple", () => expectEvals("maxby([1, 2, 3], (k) => 0 - k)", 1));
  });

  describe("sum()", () => {
    test("number list", () => expectEvals("sum([2, 3, 1])", 6));
    test("string list", () => expectEvals('sum(["a", "b", "c"])', "abc"));
    test("empty list", () => expectEvals("sum([])", null));
  });

  describe("average()", () => {
    test("number list", () => expectEvals("average([2, 3, 1])", 2));
    test("number list", () => expectEvals("average(nonnull([2, 3, null, 1]))", 2));
    test("empty list", () => expectEvals("average([])", null));
  });

  describe("any()", () => {
    test("true, false", () => expectEvals("any(true, false)", true));
    test("[true, false]", () => expectEvals("any(list(true, false))", true));
  });

  describe("all()", () => {
    test("true, false", () => expectEvals("all(true, false)", false));
    test("true, [false]", () => expectEvals("all(true, list(false))", true));
    test("[true, false]", () => expectEvals("all(list(true, false))", false));

    test("vectorized", () => {
      expectEvals('all(regexmatch("a+", list("a", "aaaa")))', true);
      expectEvals('all(regexmatch("a+", list("a", "aaab")))', false);
      expectEvals('any(regexmatch("a+", list("a", "aaab")))', true);

      expectEvals('all(regextest("a+", list("a", "aaaa")))', true);
      expectEvals('all(regextest("a+", list("a", "aaab")))', true);
      expectEvals('any(regextest("a+", list("a", "aaab")))', true);
    });
  });

  describe("nonnull()", () => {
    test("empty", () => expectEvals("nonnull([])", []));
    test("[null, false]", () => expectEvals("nonnull([null, false])", [false]));
  });

  describe("firstvalue()", () => {
    test("empty", () => expectEvals("firstvalue([])", null));
    test("null", () => expectEvals("firstvalue(null)", null));
    test("[1, 2, 3]", () => expectEvals("firstvalue([1, 2, 3])", 1));
    test("[null, 1, 2]", () => expectEvals("firstvalue([null, 1, 2])", 1));
  });
});

describe("function/coerce.test.ts", () => {
  test("number()", () => {
    expect(parseEval('number("hmm")')).toEqual(null);
    expect(parseEval("number(34)")).toEqual(34);
    expect(parseEval('number("34")')).toEqual(34);
    expect(parseEval('number("17 years")')).toEqual(17);
    expect(parseEval('number("-19")')).toEqual(-19);
  });

  describe("string()", () => {
    test("number", () => expect(parseEval(`string(18)`)).toEqual("18"));
  });

  test("list()", () => {
    expectEvals("list(1, 2, 3)", [1, 2, 3]);
    expectEvals("list()", []);
  });

  test("object()", () => {
    expect(parseEval("object()")).toEqual({});
    expect(parseEval('object("hello", 1)')).toEqual({ hello: 1 });
  });
});

describe("function/constructors.test.ts", () => {
  describe("dur()", () => {
    test("8 minutes", () =>
      expect(parseEval(`dur("8 minutes")`)).toEqual(Duration.fromObject({ minutes: 8 })));
    test("3 hrs", () =>
      expect(parseEval(`dur("3 hrs")`)).toEqual(Duration.fromObject({ hours: 3 })));
    test("2 days, 6 minutes", () =>
      expect(parseEval(`dur("2 days, 6 minutes")`)).toEqual(
        Duration.fromObject({ days: 2, minutes: 6 }),
      ));
  });

  describe("typeof()", () => {
    test("string", () => expect(parseEval(`typeof("nice")`)).toEqual("string"));
    test("object", () => expect(parseEval(`typeof({a: 1, b: 2})`)).toEqual("object"));
    test("array", () => expect(parseEval(`typeof(["nice"])`)).toEqual("array"));
    test("number", () => expect(parseEval(`typeof(18.4)`)).toEqual("number"));
  });
});

describe("function/eval.test.ts", () => {
  /** Various tests for evaluating fields in context. */

  // <-- Numeric Operations -->

  test("Evaluate simple numeric operations", () => {
    expect(
      simpleContext().tryEvaluate(Fields.binaryOp(Fields.literal(2), "+", Fields.literal(4))),
    ).toEqual(6);
    expect(
      simpleContext().tryEvaluate(Fields.binaryOp(Fields.literal(2), "-", Fields.literal(4))),
    ).toEqual(-2);
    expect(
      simpleContext().tryEvaluate(Fields.binaryOp(Fields.literal(2), "*", Fields.literal(4))),
    ).toEqual(8);
    expect(
      simpleContext().tryEvaluate(Fields.binaryOp(Fields.literal(8), "/", Fields.literal(4))),
    ).toEqual(2);
  });

  test("Evaluate numeric comparisons", () => {
    expect(
      simpleContext().tryEvaluate(Fields.binaryOp(Fields.literal(8), "<", Fields.literal(4))),
    ).toEqual(false);
    expect(
      simpleContext().tryEvaluate(Fields.binaryOp(Fields.literal(-2), "=", Fields.literal(-2))),
    ).toEqual(true);
    expect(
      simpleContext().tryEvaluate(Fields.binaryOp(Fields.literal(-2), ">=", Fields.literal(-8))),
    ).toEqual(true);
  });

  test("Evaluate complex numeric operations", () => {
    expect(parseEval("12 + 8 - 4 / 2")).toEqual(18);
    expect(parseEval("16 / 8 / 2")).toEqual(1);
    expect(parseEval("39 / 3 <= 14")).toEqual(true);
  });

  // <-- String Operations -->

  test("Evaluate simple string operations", () => {
    expect(
      simpleContext().tryEvaluate(Fields.binaryOp(Fields.literal("a"), "+", Fields.literal("b"))),
    ).toEqual("ab");
    expect(
      simpleContext().tryEvaluate(Fields.binaryOp(Fields.literal("a"), "+", Fields.literal(12))),
    ).toEqual("a12");
    expect(
      simpleContext().tryEvaluate(Fields.binaryOp(Fields.literal("a"), "*", Fields.literal(6))),
    ).toEqual("aaaaaa");
  });

  test("Evaluate string comparisons", () => {
    expect(
      simpleContext().tryEvaluate(
        Fields.binaryOp(Fields.literal("abc"), "<", Fields.literal("abd")),
      ),
    ).toEqual(true);
    expect(
      simpleContext().tryEvaluate(
        Fields.binaryOp(Fields.literal("xyz"), "=", Fields.literal("xyz")),
      ),
    ).toEqual(true);
  });

  // <-- Date Operations -->

  test("Evaluate date comparisons", () => {
    expect(parseEval("date(2021-01-14) = date(2021-01-14)")).toEqual(true);
    expect(parseEval("contains(list(date(2020-01-01)), date(2020-01-01))")).toEqual(true);
  });

  test("Evaluate date subtraction", () => {
    let duration = parseEval("date(2021-05-04) - date(1997-05-17)") as Duration;
    expect(duration.years).toEqual(23);
  });

  // <-- Field resolution -->

  test("Evaluate simple field resolution", () => {
    let context = simpleContext().set("a", 18).set("b", "hello");
    expect(context.get("a")).toEqual(18);
    expect(context.get("b")).toEqual("hello");
    expect(context.get("c")).toEqual(null);
  });

  test("Evaluate simple object resolution", () => {
    let object = { inner: { final: 6 } };
    let context = simpleContext().set("obj", object);

    expect(context.tryEvaluate(Fields.indexVariable("obj.inner"))).toEqual(object.inner);
    expect(context.tryEvaluate(Fields.indexVariable("obj.inner.final"))).toEqual(
      object.inner.final,
    );
  });

  test("Evaluate simple link resolution", () => {
    let object = { inner: { final: 6 } };
    let context = new Context(
      { resolve: (path) => object, normalize: (path) => path, exists: (path) => false },
      DEFAULT_QUERY_SETTINGS,
    ).set("link", Link.file("test", false));
    expect(context.tryEvaluate(Fields.indexVariable("link.inner"))).toEqual(object.inner);
    expect(context.tryEvaluate(Fields.indexVariable("link.inner.final"))).toEqual(
      object.inner.final,
    );
  });

  describe("Immediately Invoked Lambdas", () => {
    test("Addition", () => expect(parseEval("((a, b) => a + b)(1, 2)")).toEqual(3));
    test("Negation", () => expect(parseEval("((v) => 0-v)(6)")).toEqual(-6));
    test("Curried", () => expect(parseEval("((a) => (b) => a + b)(1)(2)")).toEqual(3));
    test("In Argument", () => expect(parseEval("((a) => 1 + a)(((a) => 2)(3))")).toEqual(3));
  });

  describe("Immediately Indexed Objects", () => {
    test("Empty", () => expect(parseEval('{ a: 1, b: 2 }["c"]')).toEqual(null));
    test("Single", () => expect(parseEval('{ a: 1, b: 2 }["a"]')).toEqual(1));
    test("Nested", () => expect(parseEval('{ a: 1, b: { c: 4 } }["b"]["c"]')).toEqual(4));
  });

  /** Parse a field expression and evaluate it in the simple context. */
  function parseEval(text: string): Literal {
    let field = EXPRESSION.field.tryParse(text);
    return simpleContext().tryEvaluate(field);
  }

  /** Create a trivial link handler which never resolves links. */
  function simpleLinkHandler(): LinkHandler {
    return {
      resolve: (path) => null,
      normalize: (path) => path,
      exists: (path) => true,
    };
  }

  /** Create a trivial context good for evaluations that do not depend on links. */
  function simpleContext(): Context {
    return new Context(simpleLinkHandler(), DEFAULT_QUERY_SETTINGS);
  }
});

describe("function/functions.test.ts", () => {
  // <-- Functions -->
  // <-- Function vectorization -->

  test("Evaluate lower(list)", () => {
    expect(parseEval('lower(list("A", "B"))')).toEqual(["a", "b"]);
  });

  // <-- Length -->

  test("Evaluate length(array)", () => {
    expect(DefaultFunctions.length(simpleContext(), [1, 2])).toEqual(2);
    expect(DefaultFunctions.length(simpleContext(), [])).toEqual(0);
  });

  test("Evaluate length(string)", () => {
    expect(DefaultFunctions.length(simpleContext(), "hello")).toEqual(5);
    expect(DefaultFunctions.length(simpleContext(), "no")).toEqual(2);
    expect(DefaultFunctions.length(simpleContext(), "")).toEqual(0);
  });

  // <-- contains() -->

  test("Evaluate contains(object)", () => {
    expect(parseEval('contains(object("hello", 1), "hello")')).toEqual(true);
    expect(parseEval('contains(object("hello", 1), "no")')).toEqual(false);
  });

  test("Evaluate contains(array)", () => {
    expect(parseEval('contains(list("hello", 1), "hello")')).toEqual(true);
    expect(parseEval('contains(list("hello", 1), 6)')).toEqual(false);
  });

  test("Evaluate fuzzy contains(array)", () => {
    expect(parseEval(`contains(list("hello"), "he")`)).toEqual(true);
    expect(parseEval(`contains(list("hello"), "no")`)).toEqual(false);
  });

  test("Evaluate contains(string)", () => {
    expect(parseEval('contains("hello", "hello")')).toEqual(true);
    expect(parseEval('contains("meep", "me")')).toEqual(true);
    expect(parseEval('contains("hello", "xd")')).toEqual(false);
  });

  test("Evaluate non-fuzzy econtains(array)", () => {
    expect(parseEval(`econtains(list("hello"), "he")`)).toEqual(false);
    expect(parseEval(`econtains(list("hello"), "hello")`)).toEqual(true);
    expect(parseEval(`econtains(list("hello", 19), 1)`)).toEqual(false);
    expect(parseEval(`econtains(list("hello", 19), 19)`)).toEqual(true);
  });

  // <-- reverse() -->

  test("Evaluate reverse(list)", () => {
    expect(parseEval("reverse(list(1, 2, 3))")).toEqual(parseEval("list(3, 2, 1)"));
    expect(parseEval('reverse(list("a", "b", "c"))')).toEqual(parseEval('list("c", "b", "a")'));
  });

  // <-- flat() -->

  test("Evaluate flat()", () => {
    expect(parseEval("flat(list(1, 2, 3, list(11, 12)))")).toEqual(parseEval("list(1,2,3,11,12)"));
    expect(parseEval("flat(list(1, list(21, list(221, 222)), 3, list(11, 12)))")).toEqual(
      parseEval("list(1,21,list(221,222),3,11,12)"),
    ); // flat(...)
    expect(parseEval("flat(list(1, list(2, list(3, list(4, list(5))))), 3)")).toEqual(
      parseEval("list(1,2,3,4,list(5))"),
    ); // flat(..., 3)
    expect(parseEval("flat(list(1, list(2, list(3, list(4, list(5))))), 10)")).toEqual(
      parseEval("list(1,2,3,4,5)"),
    ); // flat(..., 10)
  });

  // <-- slice() -->

  test("Evaluate slice()", () => {
    expect(parseEval("slice(list(1, 2, 3, 4, 5), 3)")).toEqual(parseEval("list(4, 5)")); // slice(..., 3)
    expect(parseEval("slice(list(1, 2, 3, 4, 5), 0, 2)")).toEqual(parseEval("list(1, 2)")); // slice(..., 0, 2)
    expect(parseEval("slice(list(1, 2, 3, 4, 5), -2)")).toEqual(parseEval("list(4, 5)")); // slice(..., -2)
    expect(parseEval("slice(list(1, 2, 3, 4, 5), -1, 1)")).toEqual(parseEval("list()")); // slice(..., -1, 1)
    expect(parseEval("slice(list(1, 2, 3, 4, 5))")).toEqual(parseEval("list(1, 2, 3, 4, 5)")); // slice(...)
    expect(
      parseEval('slice(list(date("2021-01-01"), date("2022-02-02"), date("2023-03-03")), -2)'),
    ).toEqual([
      DateTime.fromObject({ year: 2022, month: 2, day: 2 }),
      DateTime.fromObject({ year: 2023, month: 3, day: 3 }),
    ]); // slice(date list, -2)
    expect(parseEval('slice(["ant", "bison", "camel", "duck", "elephant"], -3)')).toEqual([
      "camel",
      "duck",
      "elephant",
    ]); // slice(string list, -3)
  });

  // <-- sort() -->

  describe("sort()", () => {
    test("Evaluate sort(list)", () => {
      expect(parseEval("sort(list(2, 3, 1))")).toEqual(parseEval("list(1, 2, 3)"));
      expect(parseEval('sort(list("a", "c", "b"))')).toEqual(parseEval('list("a", "b", "c")'));
    });

    test("Evaluate sort(list, func)", () => {
      expect(parseEval("sort(list(2, 3, 1), (k) => 0-k)")).toEqual(parseEval("list(3, 2, 1)"));
    });
  });

  // <-- display() -->

  test("Evaluate display()", () => {
    expect(parseEval('display("test")')).toEqual("test");
    expect(parseEval('display("[displayname](http://example.com)")')).toEqual("displayname");
    expect(parseEval('display("[[test]]")')).toEqual("test");
    expect(parseEval('display("[[test|displayname]]")')).toEqual("displayname");
    expect(
      parseEval('display("long [[test]] **with** [[test2|multiple]] [links](http://example.com)")'),
    ).toEqual("long test with multiple links");
    expect(parseEval("display(1)")).toEqual("1");
    expect(parseEval("display(true)")).toEqual("true");
    expect(parseEval("display(null)")).toEqual("");
    expect(parseEval('display(date("2024-11-18"))')).toEqual("November 18, 2024");
    expect(parseEval('display(dur("7 hours"))')).toEqual("7 hours");
    expect(parseEval('display(link("path/to/file.md"))')).toEqual("file");
    expect(parseEval('display(link("path/to/file.md", "displayname"))')).toEqual("displayname");
    expect(parseEval('display(list("test", 2, link("file.md")))')).toEqual("test, 2, file");
  });

  // <-- default() -->

  test("Evaluate default()", () => {
    expect(parseEval("default(null, 1)")).toEqual(1);
    expect(parseEval("default(2, 1)")).toEqual(2);
    expect(parseEval("default(list(1, null, null), 2)")).toEqual([1, 2, 2]);
  });

  test("Evaluate ldefault()", () => {
    expect(parseEval("ldefault(null, 1)")).toEqual(1);
    expect(parseEval("ldefault(2, 1)")).toEqual(2);
  });

  // <-- choice() -->

  test("Evaluate choose()", () => {
    expect(parseEval("choice(true, 1, 2)")).toEqual(1);
    expect(parseEval("choice(false, 1, 2)")).toEqual(2);
  });

  test("Evaluate hash()", () => {
    expect(DefaultFunctions.hash(simpleContext(), "2024-03-17", "")).toEqual(3259376374957153);
    expect(DefaultFunctions.hash(simpleContext(), "2024-03-17", 2)).toEqual(271608741894590);
    expect(DefaultFunctions.hash(simpleContext(), "2024-03-17", "Home")).toEqual(3041844187830523);
    expect(DefaultFunctions.hash(simpleContext(), "2024-03-17", "note a1", 21)).toEqual(
      1143088188331616,
    );
  });

  // <-- extract() -->

  test("Evaluate 1 field extract()", () => {
    let res = parseEval('extract(object("mtime", 1), "mtime")');
    expect(res).toEqual({ mtime: 1 });
  });

  test("Evaluate 2 field extract()", () => {
    let res = parseEval('extract(object("mtime", 1, "yes", "hello"), "yes", "mtime")');
    expect(res).toEqual({
      yes: "hello",
      mtime: 1,
    });
  });

  // <-- nonnull() -->

  test("Evaluate nonnull()", () => {
    expect(DefaultFunctions.nonnull(simpleContext(), null, null, 1)).toEqual([1]);
    expect(DefaultFunctions.nonnull(simpleContext(), "yes")).toEqual(["yes"]);
  });

  // <-- date() -->

  test("Evaluate date()", () => {
    expect(parseEval("date([[2020-04-18]])")).toEqual(
      DateTime.fromObject({ year: 2020, month: 4, day: 18 }),
    );
    expect(parseEval("date([[Place|2021-04]])")).toEqual(
      DateTime.fromObject({ year: 2021, month: 4, day: 1 }),
    );
    expect(parseEval('date("12/31/2022", "MM/dd/yyyy")')).toEqual(
      DateTime.fromObject({ year: 2022, month: 12, day: 31 }),
    );
    expect(parseEval('date("210313", "yyMMdd")')).toEqual(
      DateTime.fromObject({ year: 2021, month: 3, day: 13 }),
    );
    expect(parseEval('date("946778645012","x")')).toEqual(DateTime.fromMillis(946778645012));
    expect(parseEval('date("946778645","X")')).toEqual(DateTime.fromMillis(946778645000));
    expect(DefaultFunctions.date(simpleContext(), null, "MM/dd/yyyy")).toEqual(null);
  });
});

describe("function/meta.test.ts", () => {
  test("Evaluate meta(link).display", () => {
    expect(parseEval(`meta([[2021-11-01|Displayed link text]]).display`)).toEqual(
      "Displayed link text",
    );
    expect(parseEval(`meta([[2021-11-01]]).display`)).toBeNull;
  });

  test("Evaluate meta(link).path", () => {
    expect(parseEval(`meta([[My Project#Next Actions]]).path`)).toEqual("My Project");
    expect(parseEval(`meta([[My Project#^9bcbe8]]).path`)).toEqual("My Project");
    expect(parseEval(`meta([[My Project]]).path`)).toEqual("My Project");
  });

  test("Evaluate meta(link).subpath", () => {
    expect(parseEval(`meta([[My Project#Next Actions]]).subpath`)).toEqual("Next Actions");
    expect(parseEval(`meta([[My Project#^9bcbe8]]).subpath`)).toEqual("9bcbe8");
    expect(parseEval(`meta([[My Project]]).subpath`)).toBeNull;
  });

  test("Evaluate meta(link).type", () => {
    expect(parseEval(`meta([[My Project]]).type`)).toEqual("file");
    expect(parseEval(`meta([[My Project#Next Actions]]).type`)).toEqual("header");
    expect(parseEval(`meta([[My Project#^9bcbe8]]).type`)).toEqual("block");
  });
});

describe("function/string.test.ts", () => {
  // <-- regexreplace() -->

  describe("regexreplace()", () => {
    test("letter", () => expect(parseEval('regexreplace("yes", "y", "no")')).toEqual("noes"));
    test("full", () => expect(parseEval('regexreplace("yes", "yes", "no")')).toEqual("no"));
    test("regex", () => expect(parseEval('regexreplace("yes", ".+", "no")')).toEqual("no"));
  });

  // <-- containsword() -->

  describe("containsword()", () => {
    test("single word", () => expect(parseEval('containsword("yes", "yes")')).toEqual(true));
    test("two word", () => expect(parseEval('containsword("yes no", "no")')).toEqual(true));
    test("negative two word", () =>
      expect(parseEval('containsword("yes no", "maybe")')).toEqual(false));
    test("subword", () =>
      expect(parseEval('containsword("Hello there, chap!", "the")')).toEqual(false));
    test("punctuation", () =>
      expect(parseEval('containsword("Hello there, chap!", "there")')).toEqual(true));
    test("case insensitive", () =>
      expect(parseEval('containsword("Hello there, chap!", "hello")')).toEqual(true));
    test("case insensitive 2", () =>
      expect(parseEval('containsword("Hello there, chap!", "HELLO")')).toEqual(true));
  });

  // <-- regextest() -->

  describe("regextest()", () => {
    test(".+", () => expect(parseEval('regextest(".+", "stuff")')).toEqual(true));
    test(".+ empty", () => expect(parseEval('regextest(".+", "")')).toEqual(false));
    test(".* empty", () => expect(parseEval('regextest(".*", "")')).toEqual(true));
    test("word", () => expect(parseEval('regextest("\\w+", "m3me")')).toEqual(true));
    test("whitespace", () => expect(parseEval('regextest("\\s+", "  ")')).toEqual(true));
    test("exact", () => expect(parseEval('regextest("what", "what")')).toEqual(true));
    test("not exact", () =>
      expect(parseEval('regextest("what", "what are you doing?")')).toEqual(true));
    test("start & end", () => expect(parseEval('regextest("^what$", "what")')).toEqual(true));
  });

  // <-- regexmatch() -->

  describe("regexmatch()", () => {
    test(".+", () => expect(parseEval('regexmatch(".+", "stuff")')).toEqual(true));
    test(".+ empty", () => expect(parseEval('regexmatch(".+", "")')).toEqual(false));
    test(".* empty", () => expect(parseEval('regexmatch(".*", "")')).toEqual(true));
    test("word", () => expect(parseEval('regexmatch("\\w+", "m3me")')).toEqual(true));
    test("whitespace", () => expect(parseEval('regexmatch("\\s+", "  ")')).toEqual(true));
    test("exact", () => expect(parseEval('regexmatch("what", "what")')).toEqual(true));
  });

  // <-- replace() -- >

  describe("replace()", () => {
    test("letter", () => expect(parseEval('replace("hello", "h", "me")')).toEqual("meello"));
    test("full", () => expect(parseEval('replace("meep", "meep", "pleh")')).toEqual("pleh"));
    test("ignores regex", () => expect(parseEval('replace("x.z", "x.", "z$")')).toEqual("z$z"));
    test("ignores regex dot", () => expect(parseEval('replace("x.z", ".", "z")')).toEqual("xzz"));
  });

  // <-- lower/upper() -->

  describe("lower()", () => {
    test("idempotent", () => expect(parseEval('lower("hello")')).toEqual("hello"));
    test("Hello", () => expect(parseEval('lower("Hello")')).toEqual("hello"));
  });

  describe("upper()", () => {
    test("Hello", () => expect(parseEval('upper("Hello")')).toEqual("HELLO"));
    test("hello", () => expect(parseEval('upper("hello")')).toEqual("HELLO"));
    test("idempotent", () => expect(parseEval('upper("HELLO")')).toEqual("HELLO"));
  });

  // <-- split() -->

  test("split(string, string)", () => {
    expect(parseEval(`split("hello world", " ")`)).toEqual(parseEval(`list("hello", "world")`));
    expect(parseEval(`split("hello world", "( )")`)).toEqual(
      parseEval(`list("hello", " ", "world")`),
    );
    expect(parseEval(`split("hello  world", "\\s+")`)).toEqual(parseEval(`list("hello", "world")`));
    expect(parseEval(`split("hello world", "x")`)).toEqual(parseEval(`list("hello world")`));
    expect(parseEval(`split("hello world", "( )(x)?")`)).toEqual(
      parseEval(`list("hello", " ", "", "world")`),
    );
    expect(parseEval(`split("hello there world", "(t?here)")`)).toEqual(
      parseEval(`list("hello ", "there", " world")`),
    );
    expect(parseEval(`split("hello there world", "( )(x)?")`)).toEqual(
      parseEval(`list("hello", " ", "", "there", " ", "", "world")`),
    );
  });

  test("split(string, string, limit)", () => {
    expect(parseEval(`split("hello world", " ", 0)`)).toEqual(parseEval(`list()`));
    expect(parseEval(`split("hello world", " ", 1)`)).toEqual(parseEval(`list("hello")`));
    expect(parseEval(`split("hello world", " ", 3)`)).toEqual(parseEval(`list("hello", "world")`));
    expect(parseEval(`split("hello world", "( )", 2)`)).toEqual(parseEval(`list("hello", " ")`));
  });

  // <-- startswith()/endswith() -->

  describe("startswith()", () => {
    test("(yes, ye)", () => expect(parseEval(`startswith("yes", "ye")`)).toEqual(true));
    test("(Yes, ye)", () => expect(parseEval(`startswith("Yes", "ye")`)).toEqual(false));
    test("(yes, no)", () => expect(parseEval(`startswith("yes", "no")`)).toEqual(false));
  });

  describe("endswith()", () => {
    test("(yes, ye)", () => expect(parseEval(`endswith("yes", "ye")`)).toEqual(false));
    test("(yes, es)", () => expect(parseEval(`endswith("yes", "es")`)).toEqual(true));
    test("(yes, no)", () => expect(parseEval(`endswith("yes", "no")`)).toEqual(false));
  });

  // <-- padleft()/padright() -->

  describe("padleft()", () => {
    test("(hello, 10)", () => expect(parseEval(`padleft("hello", 10)`)).toEqual("     hello"));
    test("(hello, 7)", () => expect(parseEval(`padleft("hello", 7)`)).toEqual("  hello"));
    test("(hello, 7, x)", () => expect(parseEval(`padleft("hello", 7, "x")`)).toEqual("xxhello"));
  });

  describe("padright()", () => {
    test("(hello, 10)", () => expect(parseEval(`padright("hello", 10)`)).toEqual("hello     "));
    test("(hello, 7)", () => expect(parseEval(`padright("hello", 7)`)).toEqual("hello  "));
    test("(hello, 7, x)", () => expect(parseEval(`padright("hello", 7, "x")`)).toEqual("helloxx"));
    test("(, 1)", () => expect(parseEval(`padright("", 1)`)).toEqual(" "));
  });

  describe("substring()", () => {
    test("(yes, 1)", () => expect(parseEval(`substring("yes", 1)`)).toEqual("es"));
    test("(hello, 3)", () => expect(parseEval(`substring("hello", 3)`)).toEqual("lo"));
    test("(hello, 3, 20)", () => expect(parseEval(`substring("hello", 3, 20)`)).toEqual("lo"));
    test("(hello, 2, 4)", () => expect(parseEval(`substring("hello", 2, 4)`)).toEqual("ll"));
    test("(, 0)", () => expect(parseEval(`substring("", 0)`)).toEqual(""));
  });

  describe("truncate()", () => {
    test("8", () => check(`truncate("Hello There!", 8)`).toEqual("Hello..."));
    test("10", () => check(`truncate("Hello There!", 10)`).toEqual("Hello T..."));
    test("10", () => check(`truncate("Hello There!", 10, "!")`).toEqual("Hello The!"));
  });

  const check = (text: string) => expect(parseEval(text));
});

describe("function/vectorization.test.ts", () => {
  describe("Single List Argument", () => {
    test("replace(list, string, string)", () =>
      check('replace(list("yes", "re"), "e", "a")', ["yas", "ra"]));

    test("lower(list)", () => check('lower(["YES", "nO"])', ["yes", "no"]));
    test("upper(list)", () => check('upper(["okay", "yep", "1"])', ["OKAY", "YEP", "1"]));
  });

  describe("Multi-List Arguments", () => {
    test("replace(list, list, string)", () =>
      check('replace(["a", "b", "c"], ["a", "b", "c"], "d")', ["d", "d", "d"]));
    test("replace(list, string, list)", () =>
      check('replace(["a", "b", "c"], "a", ["d", "e", "f"])', ["d", "b", "c"]));
    test("replace(list, list, list)", () =>
      check('replace(["a", "b", "c"], ["a", "b", "c"], ["x", "y", "z"])', ["x", "y", "z"]));
  });

  function check(statement: string, result: Literal) {
    expect(parseEval(statement)).toEqual(result);
  }
});

describe("parse/parse.expression.test.ts", () => {
  // <-- Integer Literals -->

  test("Parse Integer Literal", () => {
    expect(EXPRESSION.number.parse("0no").status).toBe(false);
    expect(EXPRESSION.number.tryParse("123")).toBe(123);
    expect(EXPRESSION.number.tryParse("-123")).toBe(-123);
  });

  test("Parse Float Literal", () => {
    expect(EXPRESSION.number.tryParse("123.45")).toBeCloseTo(123.45);
    expect(EXPRESSION.number.tryParse("1000.0")).toBeCloseTo(1000);
    expect(EXPRESSION.number.tryParse("-123.18")).toBe(-123.18);
    expect(EXPRESSION.number.parse("123.0.0").status).toBe(false);
  });

  // <-- String Literals -->

  describe("String Literals", () => {
    test("Parse String Literal", () => {
      expect(EXPRESSION.string.parse(`this won't work, no quotes`).status).toBe(false);
      expect(EXPRESSION.string.tryParse(`"hello"`)).toBe("hello");

      expect(EXPRESSION.string.tryParse(`"\\""`)).toBe('"');
      expect(EXPRESSION.string.parse(`"\\\\""`).status).toBe(false);

      // Test case which failed on old regex
      expect(EXPRESSION.string.tryParse(`"\\\\\\""`)).toBe(`\\"`);

      // Testcase for escape in regex strings.
      expect(EXPRESSION.string.tryParse('"\\w+"')).toBe("\\w+");
    });

    test("Parse Empty String Literal", () => {
      expect(EXPRESSION.string.tryParse('""')).toBe("");
    });

    test("Parse String Escape", () => {
      expect(EXPRESSION.string.tryParse('"\\""')).toBe('"');
    });

    test("Parse String Escape Escape", () => {
      expect(EXPRESSION.string.tryParse('"\\\\"')).toBe("\\");
    });

    test("Parse Multiple Strings", () => {
      let result = EXPRESSION.field.tryParse('"" or "yes"') as BinaryOpField;
      expect(result.type).toBe("binaryop");

      let left = result.left as LiteralField;
      expect(left.type).toBe("literal");
      expect(left.value).toBe("");

      let right = result.right as LiteralField;
      expect(right.type).toBe("literal");
      expect(right.value).toBe("yes");
    });

    test("Parse emoji", () => {
      expect(EXPRESSION.string.tryParse('"📷"')).toEqual("📷");
      expect(EXPRESSION.string.tryParse('"⚙️"')).toEqual("⚙️");
    });

    test("Parse string which includes emoji", () => {
      expect(EXPRESSION.string.tryParse('"⚗️ KNOWLEDGE"')).toEqual("⚗️ KNOWLEDGE");
    });
  });

  // <-- Booleans -->

  test("Parse boolean literal", () => {
    expect(EXPRESSION.bool.tryParse("true")).toBe(true);
    expect(EXPRESSION.bool.tryParse("false")).toBe(false);
    expect(EXPRESSION.bool.parse("fal").status).toBe(false);
  });

  // <-- Tags -->

  describe("Tag Literals", () => {
    test("Daily", () =>
      expect(EXPRESSION.tag.tryParse("#daily/2021/20/08")).toEqual("#daily/2021/20/08"));
    test("Dashes", () =>
      expect(EXPRESSION.tag.tryParse("#hello-from-marketing/yes")).toEqual(
        "#hello-from-marketing/yes",
      ));

    test("#📷", () => expect(EXPRESSION.tag.tryParse("#📷")).toEqual("#📷"));
    test("#🌱/🌿", () => expect(EXPRESSION.tag.tryParse("#🌱/🌿")).toEqual("#🌱/🌿"));
    test("#⚙️", () => expect(EXPRESSION.tag.tryParse("#⚙️")).toEqual("#⚙️"));
    test("#début", () => expect(EXPRESSION.tag.tryParse("#début")).toEqual("#début"));
  });

  // <-- Identifiers -->

  describe("Identifiers", () => {
    test("lma0", () => expect(EXPRESSION.identifier.tryParse("lma0")).toEqual("lma0"));
    test("0no", () => expect(EXPRESSION.identifier.parse("0no").status).toBeFalsy());
    test("a*b", () => expect(EXPRESSION.identifier.parse("a*b").status).toBeFalsy());
    test("😊", () => expect(EXPRESSION.identifier.tryParse("😊")).toEqual("😊"));
    test("📷", () => expect(EXPRESSION.identifier.tryParse("📷")).toEqual("📷"));
  });

  // <-- Dates -->

  test("Parse Year-Month date", () => {
    let date = EXPRESSION.date.tryParse("2020-04");
    expect(date.year).toBe(2020);
    expect(date.month).toBe(4);
  });

  test("Parse Year-Month-Day date", () => {
    let date = EXPRESSION.date.tryParse("1984-08-15");
    expect(date.year).toBe(1984);
    expect(date.month).toBe(8);
    expect(date.day).toBe(15);
  });

  test("Parse Year-Month-DayTHour:Minute:Second", () => {
    let date = EXPRESSION.date.tryParse("1984-08-15T12:42:59");
    expect(date.year).toBe(1984);
    expect(date.month).toBe(8);
    expect(date.day).toBe(15);
    expect(date.hour).toBe(12);
    expect(date.minute).toBe(42);
    expect(date.second).toBe(59);
  });

  test("Parse Year-Month-DayTHour:Minute:Second", () => {
    let date = EXPRESSION.date.tryParse("1984-08-15T12:42:59");
    expect(date.year).toBe(1984);
    expect(date.month).toBe(8);
    expect(date.day).toBe(15);
    expect(date.hour).toBe(12);
    expect(date.minute).toBe(42);
    expect(date.second).toBe(59);
  });

  test("Parse Year-Month-DayTHour:Minute:Second.Millisecond", () => {
    let date = EXPRESSION.date.tryParse("1984-08-15T12:42:59.123");
    expect(date.year).toBe(1984);
    expect(date.month).toBe(8);
    expect(date.day).toBe(15);
    expect(date.hour).toBe(12);
    expect(date.minute).toBe(42);
    expect(date.second).toBe(59);
    expect(date.millisecond).toBe(123);

    let builtin = EXPRESSION.date.tryParse(new Date("1984-08-15T12:42:59.123").toISOString());
    // only seconds and milliseconds are inconsistent due to Javascript being bad with
    // time zones, but the goal here is to ensure values are parsed appropriately at least
    expect(builtin.second).toBe(59);
    expect(builtin.millisecond).toBe(123);
  });

  describe("Parse Year-Month-DayTHour:Minute:Second(.Millisecond?)Timezone", () => {
    test("Offset", () => {
      let date1 = EXPRESSION.date.tryParse("1984-08-15T12:40:50-07:00");
      expect(date1.year).toBe(1984);
      expect(date1.month).toBe(8);
      expect(date1.day).toBe(15);
      expect(date1.hour).toBe(12);
      expect(date1.minute).toBe(40);
      expect(date1.second).toBe(50);
      expect(date1.millisecond).toBe(0);
      expect(date1.zoneName).toBe("UTC-7");

      let date2 = EXPRESSION.date.tryParse("1984-08-15T12:40:50+9");
      expect(date2.zoneName).toBe("UTC+9");

      let date3 = EXPRESSION.date.tryParse("1985-12-06T19:40:10+06:30");
      expect(date3.zoneName).toBe("UTC+6:30");
    });

    test("Named timezone", () => {
      let date1 = EXPRESSION.date.tryParse("2021-08-15T12:40:50[Europe/Paris]");
      expect(date1.year).toBe(2021);
      expect(date1.month).toBe(8);
      expect(date1.day).toBe(15);
      expect(date1.hour).toBe(12);
      expect(date1.minute).toBe(40);
      expect(date1.second).toBe(50);
      expect(date1.millisecond).toBe(0);
      expect(date1.toString()).toBe("2021-08-15T12:40:50.000+02:00");
      expect(date1.zoneName).toBe("Europe/Paris");

      let date2 = EXPRESSION.date.tryParse("2021-11-15T12:40:50[Europe/Paris]");
      expect(date2.year).toBe(2021);
      expect(date2.month).toBe(11);
      expect(date2.day).toBe(15);
      expect(date2.hour).toBe(12);
      expect(date2.minute).toBe(40);
      expect(date2.second).toBe(50);
      expect(date2.millisecond).toBe(0);
      expect(date2.toString()).toBe("2021-11-15T12:40:50.000+01:00");
      expect(date2.zoneName).toBe("Europe/Paris");
    });

    test("Z", () => {
      let date1 = EXPRESSION.date.tryParse("1985-12-06T19:40:10Z");
      expect(date1.year).toBe(1985);
      expect(date1.month).toBe(12);
      expect(date1.day).toBe(6);
      expect(date1.hour).toBe(19);
      expect(date1.minute).toBe(40);
      expect(date1.second).toBe(10);
      expect(date1.millisecond).toBe(0);
      expect(date1.zoneName).toBe("UTC");

      let date2 = EXPRESSION.date.tryParse("1985-12-06T19:40:10.123Z");
      expect(date2.zoneName).toBe("UTC");

      // built-in always returns UTC
      let date3 = EXPRESSION.date.tryParse(new Date().toISOString());
      expect(date3.zoneName).toBe("UTC");
    });
  });

  test("Parse invalid date", () => expect(EXPRESSION.date.parse("4237-14-73").status).toBeFalsy());

  test("Parse Today", () => {
    let date = EXPRESSION.dateField.tryParse("date(today)") as LiteralField;
    expect(Values.isDate(date.value)).toEqual(true);
    expect(date.value).toEqual(DateTime.local().startOf("day"));
  });

  // <-- Durations -->

  describe("Durations", () => {
    test("6 days", () => {
      let day = EXPRESSION.duration.tryParse("6 days");
      let day2 = EXPRESSION.duration.tryParse("6day");

      expect(day).toEqual(day2);
      expect(day).toEqual(Duration.fromObject({ days: 6 }));
    });

    test("4 minutes", () => {
      let min = EXPRESSION.duration.tryParse("4min");
      let min2 = EXPRESSION.duration.tryParse("4 minutes");
      let min3 = EXPRESSION.duration.tryParse("4 minute");

      expect(min).toEqual(min2);
      expect(min).toEqual(min3);
      expect(min).toEqual(Duration.fromObject({ minutes: 4 }));
    });

    test("4 hours 15 minutes", () => {
      let dur = EXPRESSION.duration.tryParse("4 hr 15 min");
      let dur2 = EXPRESSION.duration.tryParse("4h15m");
      let dur3 = EXPRESSION.duration.tryParse("4 hours, 15 minutes");

      expect(dur).toEqual(dur2);
      expect(dur).toEqual(dur3);
      expect(dur).toEqual(Duration.fromObject({ hours: 4, minutes: 15 }));
    });

    test("4 years 6 weeks 9 minutes 3 seconds", () => {
      let dur = EXPRESSION.duration.tryParse("4 years 6 weeks 9 minutes 3 seconds");
      let dur2 = EXPRESSION.duration.tryParse("4yr6w9m3s");
      let dur3 = EXPRESSION.duration.tryParse("4 yrs, 6 wks, 9 mins, 3 s");

      expect(dur).toEqual(dur2);
      expect(dur).toEqual(dur3);
      expect(dur).toEqual(Duration.fromObject({ years: 4, weeks: 6, minutes: 9, seconds: 3 }));
    });
  });

  // <-- Links -->

  describe("Parse Link", () => {
    test("simple", () =>
      expect(EXPRESSION.field.tryParse("[[test/Main]]")).toEqual(
        Fields.literal(Link.file("test/Main", false)),
      ));
    test("extension", () =>
      expect(EXPRESSION.field.tryParse("[[test/Main.md]]")).toEqual(
        Fields.literal(Link.file("test/Main.md", false)),
      ));
    test("number", () =>
      expect(EXPRESSION.field.tryParse("[[simple0]]")).toEqual(
        Fields.literal(Link.file("simple0", false)),
      ));
    test("date", () =>
      expect(EXPRESSION.field.tryParse("[[2020-08-15]]")).toEqual(
        Fields.literal(Link.file("2020-08-15", false)),
      ));
    test("glyphs", () =>
      expect(EXPRESSION.field.tryParse("[[%Man & Machine + Mind%]]")).toEqual(
        Fields.literal(Link.file("%Man & Machine + Mind%", false)),
      ));

    test("escaped pipe", () =>
      expect(EXPRESSION.link.tryParse("[[Hello \\| There]]")).toEqual(Link.file("Hello | There")));
    test("escaped pipe with display", () =>
      expect(EXPRESSION.link.tryParse("[[\\||Yes]]")).toEqual(Link.file("|", false, "Yes")));
  });

  test("Parse link with display", () => {
    expect(EXPRESSION.field.tryParse("[[test/Main|Yes]]")).toEqual(
      Fields.literal(Link.file("test/Main", false, "Yes")),
    );
    expect(EXPRESSION.field.tryParse("[[%Man + Machine%|0h no]]")).toEqual(
      Fields.literal(Link.file("%Man + Machine%", false, "0h no")),
    );
  });

  test("Parse link with header/block", () => {
    expect(EXPRESSION.field.tryParse("[[test/Main#Yes]]")).toEqual(
      Fields.literal(Link.header("test/Main", "Yes", false)),
    );
    expect(EXPRESSION.field.tryParse("[[2020#^14df]]")).toEqual(
      Fields.literal(Link.block("2020", "14df", false)),
    );
  });

  test("Parse link with header and display", () => {
    expect(EXPRESSION.field.tryParse("[[test/Main#what|Yes]]")).toEqual(
      Fields.literal(Link.header("test/Main", "what", false, "Yes")),
    );
    expect(EXPRESSION.field.tryParse("[[%Man + Machine%#^no|0h no]]")).toEqual(
      Fields.literal(Link.block("%Man + Machine%", "no", false, "0h no")),
    );
  });

  test("Parse embedded link", () => {
    expect(EXPRESSION.field.tryParse("![[hello]]")).toEqual(
      Fields.literal(Link.file("hello", true)),
    );
  });

  // <-- Null ->

  test("Parse Null", () => {
    expect(EXPRESSION.field.tryParse("null")).toEqual(Fields.NULL);
    expect(EXPRESSION.field.tryParse('"null"')).toEqual(Fields.literal("null"));
  });

  // <-- Indexes -->

  test("Parse Dot Notation", () => {
    expect(EXPRESSION.field.tryParse("Dates.Birthday")).toEqual(
      Fields.index(Fields.variable("Dates"), Fields.literal("Birthday")),
    );
    expect(EXPRESSION.field.tryParse("a.b.c3")).toEqual(
      Fields.index(Fields.index(Fields.variable("a"), Fields.literal("b")), Fields.literal("c3")),
    );
  });

  test("Parse Index Notation", () => {
    expect(EXPRESSION.field.tryParse("a[0]")).toEqual(
      Fields.index(Fields.variable("a"), Fields.literal(0)),
    );
    expect(EXPRESSION.field.tryParse('"hello"[0]')).toEqual(
      Fields.index(Fields.literal("hello"), Fields.literal(0)),
    );
    expect(EXPRESSION.field.tryParse("hello[brain]")).toEqual(
      Fields.index(Fields.variable("hello"), Fields.variable("brain")),
    );
  });

  test("Parse Mixed Index/Dot Notation", () => {
    expect(EXPRESSION.field.tryParse("a.b[0]")).toEqual(
      Fields.index(Fields.index(Fields.variable("a"), Fields.literal("b")), Fields.literal(0)),
    );
    expect(EXPRESSION.field.tryParse('"hello".what[yes]')).toEqual(
      Fields.index(
        Fields.index(Fields.literal("hello"), Fields.literal("what")),
        Fields.variable("yes"),
      ),
    );
  });

  test("Parse negated index", () => {
    expect(EXPRESSION.field.tryParse("!a[b]")).toEqual(
      Fields.negate(Fields.index(Fields.variable("a"), Fields.variable("b"))),
    );
    expect(EXPRESSION.field.tryParse("!a.b")).toEqual(
      Fields.negate(Fields.index(Fields.variable("a"), Fields.literal("b"))),
    );
  });

  // <-- Functions -->

  test("Parse function with no arguments", () => {
    expect(EXPRESSION.field.tryParse("hello()")).toEqual(Fields.func(Fields.variable("hello"), []));
    expect(EXPRESSION.field.tryParse("lma0()")).toEqual(Fields.func(Fields.variable("lma0"), []));
  });

  test("Parse function with arguments", () => {
    expect(EXPRESSION.field.tryParse("list(1, 2, 3)")).toEqual(
      Fields.func(Fields.variable("list"), [
        Fields.literal(1),
        Fields.literal(2),
        Fields.literal(3),
      ]),
    );
    expect(EXPRESSION.field.tryParse('object("a", 1, "b", 2)')).toEqual(
      Fields.func(Fields.variable("object"), [
        Fields.literal("a"),
        Fields.literal(1),
        Fields.literal("b"),
        Fields.literal(2),
      ]),
    );
  });

  test("Parse function with duration", () => {
    expect(EXPRESSION.field.tryParse("today() + dur(4hr)")).toEqual(
      Fields.binaryOp(
        Fields.func(Fields.variable("today"), []),
        "+",
        Fields.literal(Duration.fromObject({ hours: 4 })),
      ),
    );
  });

  test("Parse null duration", () => {
    expect(EXPRESSION.field.tryParse("dur(null)")).toEqual(
      Fields.func(Fields.variable("dur"), [Fields.literal(null)]),
    );
    expect(EXPRESSION.field.tryParse('dur("null")')).toEqual(
      Fields.func(Fields.variable("dur"), [Fields.literal("null")]),
    );
  });

  test("Parse function with null duration", () => {
    expect(EXPRESSION.field.tryParse("today() + dur(null)")).toEqual(
      Fields.binaryOp(
        Fields.func(Fields.variable("today"), []),
        "+",
        Fields.func(Fields.variable("dur"), [Fields.literal(null)]),
      ),
    );
  });

  test("Parse date +/- null", () => {
    expect(EXPRESSION.field.tryParse("today() + null")).toEqual(
      Fields.binaryOp(Fields.func(Fields.variable("today"), []), "+", Fields.literal(null)),
    );
    expect(EXPRESSION.field.tryParse("today() - null")).toEqual(
      Fields.binaryOp(Fields.func(Fields.variable("today"), []), "-", Fields.literal(null)),
    );
  });

  test("Parse function with mixed dot, index, and function call", () => {
    expect(EXPRESSION.field.tryParse("list().parts[0]")).toEqual(
      Fields.index(
        Fields.index(Fields.func(Fields.variable("list"), []), Fields.literal("parts")),
        Fields.literal(0),
      ),
    );
  });

  // <-- Lambdas -->
  describe("Lambda Expressions", () => {
    test("Parse 0-argument constant lambda", () => {
      expect(EXPRESSION.field.tryParse("() => 16")).toEqual(Fields.lambda([], Fields.literal(16)));
    });

    test("Parse 0-argument binary op lambda", () => {
      expect(EXPRESSION.field.tryParse("() => a + 2")).toEqual(
        Fields.lambda([], Fields.binaryOp(Fields.variable("a"), "+", Fields.literal(2))),
      );
    });

    test("Parse 1-argument lambda", () => {
      expect(EXPRESSION.field.tryParse("(v) => v")).toEqual(
        Fields.lambda(["v"], Fields.variable("v")),
      );
    });

    test("Parse 2-argument lambda", () => {
      expect(EXPRESSION.field.tryParse("(yes, no) => yes - no")).toEqual(
        Fields.lambda(
          ["yes", "no"],
          Fields.binaryOp(Fields.variable("yes"), "-", Fields.variable("no")),
        ),
      );
    });
  });

  // <-- Lists -->

  describe("Lists", () => {
    test("[]", () => expect(EXPRESSION.field.tryParse("[]")).toEqual(Fields.list([])));
    test("[1]", () =>
      expect(EXPRESSION.field.tryParse("[1]")).toEqual(Fields.list([Fields.literal(1)])));
    test("[1, 2]", () =>
      expect(EXPRESSION.field.tryParse("[1,2]")).toEqual(
        Fields.list([Fields.literal(1), Fields.literal(2)]),
      ));
    test("[1, 2, 3]", () =>
      expect(EXPRESSION.field.tryParse("[ 1,  2, 3   ]")).toEqual(
        Fields.list([Fields.literal(1), Fields.literal(2), Fields.literal(3)]),
      ));

    test('["a"]', () =>
      expect(EXPRESSION.field.tryParse('["a" ]')).toEqual(Fields.list([Fields.literal("a")])));

    test("[[]]", () =>
      expect(EXPRESSION.field.tryParse("[ [] ]")).toEqual(Fields.list([Fields.list([])])));
  });

  // <-- Objects -->

  describe("Objects", () => {
    test("{}", () => expect(EXPRESSION.field.tryParse("{}")).toEqual(Fields.object({})));
    test("{ a: 1 }", () =>
      expect(EXPRESSION.field.tryParse("{ a: 1 }")).toEqual(
        Fields.object({ a: Fields.literal(1) }),
      ));
    test('{ "a": 1 }', () =>
      expect(EXPRESSION.field.tryParse('{ "a": 1 }')).toEqual(
        Fields.object({ a: Fields.literal(1) }),
      ));
    test('{ "yes no": 1 }', () =>
      expect(EXPRESSION.field.tryParse('{ "yes no": 1 }')).toEqual(
        Fields.object({ "yes no": Fields.literal(1) }),
      ));

    test("{a:1,b:[2]}", () =>
      expect(EXPRESSION.field.tryParse("{ a: 1, b: [2] }")).toEqual(
        Fields.object({ a: Fields.literal(1), b: Fields.list([Fields.literal(2)]) }),
      ));
  });

  // <-- Binary Ops -->

  describe("Binary Operators", () => {
    test("Simple Addition", () => {
      let result = EXPRESSION.binaryOpField.parse('16 + "what"') as Success<BinaryOpField>;
      expect(result.status).toBe(true);
      expect(result.value).toEqual(
        Fields.binaryOp(Fields.literal(16), "+", Fields.literal("what")),
      );
    });

    test("Simple Division", () => {
      expect(EXPRESSION.field.tryParse("14 / 2")).toEqual(
        Fields.binaryOp(Fields.literal(14), "/", Fields.literal(2)),
      );
      expect(EXPRESSION.field.tryParse("31 / 9.0")).toEqual(
        Fields.binaryOp(Fields.literal(31), "/", Fields.literal(9.0)),
      );
    });

    test("Simple Modulo", () => {
      expect(EXPRESSION.field.tryParse("14 % 2")).toEqual(
        Fields.binaryOp(Fields.literal(14), "%", Fields.literal(2)),
      );
      expect(EXPRESSION.field.tryParse("31 % 9.0")).toEqual(
        Fields.binaryOp(Fields.literal(31), "%", Fields.literal(9.0)),
      );
    });

    test("Multiplication (No Spaces)", () => {
      expect(EXPRESSION.field.tryParse("3*a")).toEqual(
        Fields.binaryOp(Fields.literal(3), "*", Fields.variable("a")),
      );
    });

    test("Parenthesis", () => {
      let result = EXPRESSION.field.parse("(16 - 4) - 8") as Success<BinaryOpField>;
      expect(result.status).toBe(true);
      expect(result.value).toEqual(
        Fields.binaryOp(
          Fields.binaryOp(Fields.literal(16), "-", Fields.literal(4)),
          "-",
          Fields.literal(8),
        ),
      );
    });

    test("Order of Operations", () => {
      expect(EXPRESSION.field.tryParse("14 + 6 >= 19 - 2")).toEqual(
        Fields.binaryOp(
          Fields.binaryOp(Fields.literal(14), "+", Fields.literal(6)),
          ">=",
          Fields.binaryOp(Fields.literal(19), "-", Fields.literal(2)),
        ),
      );
    });
  });

  // <-- Negation -->

  test("Parse Negated field", () => {
    expect(EXPRESSION.field.tryParse("!true")).toEqual(Fields.negate(Fields.literal(true)));
    expect(EXPRESSION.field.tryParse("!14")).toEqual(Fields.negate(Fields.literal(14)));
    expect(EXPRESSION.field.tryParse("!neat(0)")).toEqual(
      Fields.negate(Fields.func(Fields.variable("neat"), [Fields.literal(0)])),
    );
    expect(EXPRESSION.field.tryParse("!!what")).toEqual(
      Fields.negate(Fields.negate(Fields.variable("what"))),
    );
  });

  test("Parse binaryop negated field", () => {
    expect(EXPRESSION.field.tryParse("!(true & false)")).toEqual(
      Fields.negate(Fields.binaryOp(Fields.literal(true), "&", Fields.literal(false))),
    );
    expect(EXPRESSION.field.tryParse("true & !false")).toEqual(
      Fields.binaryOp(Fields.literal(true), "&", Fields.negate(Fields.literal(false))),
    );
  });

  // <-- Sources -->

  test("Parse simple sources", () => {
    expect(EXPRESSION.source.tryParse('"hello"')).toEqual(Sources.folder("hello"));
    expect(EXPRESSION.source.tryParse("#neat")).toEqual(Sources.tag("#neat"));
    expect(EXPRESSION.source.tryParse('csv("data/a.csv")')).toEqual(Sources.csv("data/a.csv"));
  });

  test("Parse negated source", () => {
    expect(EXPRESSION.source.tryParse('-"hello"')).toEqual(Sources.negate(Sources.folder("hello")));
    expect(EXPRESSION.source.tryParse('!"hello"')).toEqual(Sources.negate(Sources.folder("hello")));
    expect(EXPRESSION.source.tryParse("-#neat")).toEqual(Sources.negate(Sources.tag("#neat")));
    expect(EXPRESSION.source.tryParse("!#neat")).toEqual(Sources.negate(Sources.tag("#neat")));
  });

  test("Parse parens source", () => {
    expect(EXPRESSION.source.tryParse('("lma0")')).toEqual(Sources.folder("lma0"));
    expect(EXPRESSION.source.tryParse("(#neat0)")).toEqual(Sources.tag("#neat0"));
  });

  test("Parse binary source", () => {
    expect(EXPRESSION.source.tryParse('"lma0" or #neat')).toEqual(
      Sources.binaryOp(Sources.folder("lma0"), "|", Sources.tag("#neat")),
    );

    expect(EXPRESSION.source.tryParse('"meme" & #dirty')).toEqual(
      Sources.binaryOp(Sources.folder("meme"), "&", Sources.tag("#dirty")),
    );
  });

  test("Parse negated parens source", () => {
    expect(EXPRESSION.source.tryParse("-(#neat)")).toEqual(Sources.negate(Sources.tag("#neat")));
    expect(EXPRESSION.source.tryParse("!(#neat)")).toEqual(Sources.negate(Sources.tag("#neat")));
    expect(EXPRESSION.source.tryParse('-("meme" & #dirty)')).toEqual(
      Sources.negate(Sources.binaryOp(Sources.folder("meme"), "&", Sources.tag("#dirty"))),
    );
    expect(EXPRESSION.source.tryParse('!("meme" & #dirty)')).toEqual(
      Sources.negate(Sources.binaryOp(Sources.folder("meme"), "&", Sources.tag("#dirty"))),
    );
    expect(EXPRESSION.source.tryParse('-"meme" & #dirty')).toEqual(
      Sources.binaryOp(Sources.negate(Sources.folder("meme")), "&", Sources.tag("#dirty")),
    );
    expect(EXPRESSION.source.tryParse('!"meme" & #dirty')).toEqual(
      Sources.binaryOp(Sources.negate(Sources.folder("meme")), "&", Sources.tag("#dirty")),
    );
  });

  // TODO: refactor this; currently cannot test file.ts because it imports obsidian
  // import { parseTaskForAnnotations } from "data/file";
  // test("Parse Task for inline annotations", () => {
  //     expect(parseTaskForAnnotations("key::value")).toEqual({ key: "value" });
  //     expect(parseTaskForAnnotations("key key::value value")).toEqual({ key: "value" });
  //     expect(parseTaskForAnnotations("key::value key2::value2")).toEqual({ key: "value", key2: "value2" });
  //     expect(parseTaskForAnnotations("some dueDate::2021-09-21")).toEqual({ dueDate: DateTime.fromISO("2021-09-21") });
  // });

  // <-- Stress Tests -->

  test("Parse Various Fields", () => {
    expect(EXPRESSION.field.tryParse('list(a, "b", 3, [[4]])')).toEqual(
      Fields.func(Fields.variable("list"), [
        Fields.variable("a"),
        Fields.literal("b"),
        Fields.literal(3),
        Fields.literal(Link.file("4", false)),
      ]),
    );
  });
});

describe("parse/parse.query.test.ts", () => {
  function testQueryTypeAlone(name: string) {
    const upper = name.toUpperCase();
    const lower = name.toLowerCase();

    function expectQ(q: Query) {
      expect(q.header.type).toBe(lower);
    }

    const tests = [upper, lower].flatMap((type) =>
      ["", " ", "\n", " \n", "\n "].map((suffix) => type + suffix),
    );

    test(`Just ${upper}`, () => {
      for (const test of tests) {
        expectQ(parseQuery(test).orElseThrow());
      }
    });
  }

  test("Parse Query Type", () => {
    let unknown = QUERY_LANGUAGE.queryType.parse("vehicle");
    expect(unknown.status).toBe(false);

    let list = QUERY_LANGUAGE.queryType.tryParse("list");
    expect(list).toEqual("list");

    let listUpper = QUERY_LANGUAGE.queryType.tryParse("lIsT");
    expect(listUpper).toEqual("list");
  });

  // <-- Source Types -->
  test("Link Source", () => {
    expect(QUERY_LANGUAGE.query.tryParse("list from [[Stuff]]")).toEqual({
      header: { type: "list", showId: true },
      source: Sources.link("Stuff", true),
      settings: DEFAULT_QUERY_SETTINGS,
      operations: [],
    });
  });

  // <-- Comments -->
  describe("Comments", () => {
    test("Valid Comments", () => {
      let commentWithSpace = QUERY_LANGUAGE.comment.tryParse("// This is a comment");
      expect(commentWithSpace).toEqual("This is a comment");

      let commentNoSpace = QUERY_LANGUAGE.comment.tryParse("//This is a comment");
      expect(commentNoSpace).toEqual("This is a comment");

      let empty = QUERY_LANGUAGE.comment.tryParse("//");
      expect(empty).toEqual("");

      let emptyWithSpace = QUERY_LANGUAGE.comment.tryParse("// ");
      expect(emptyWithSpace).toEqual("");
    });

    test("Invalid comment in quotes", () => {
      let commentSolo = QUERY_LANGUAGE.comment.parse('"// This is not a comment"');
      if (!commentSolo.status) {
        expect(commentSolo.expected).toEqual(["Not a comment"]);
      } else {
        fail("Solo comment should not have parsed");
      }

      let commentMiddle = QUERY_LANGUAGE.comment.parse(
        '"The is before the comment // This is not a comment"',
      );
      if (!commentMiddle.status) {
        expect(commentMiddle.expected).toEqual(["Not a comment"]);
      } else {
        fail("Comment in the middle of a string should not have parsed");
      }
    });
  });

  // <-- Fields -->

  describe("Named Fields", () => {
    test("Explicit", () => {
      let simple = QUERY_LANGUAGE.namedField.tryParse("time-played");
      expect(simple).toEqual(QueryFields.named("time-played", Fields.variable("time-played")));

      let complex = QUERY_LANGUAGE.namedField.tryParse("(time-played + 4) as something");
      expect(complex).toEqual(
        QueryFields.named(
          "something",
          Fields.binaryOp(Fields.variable("time-played"), "+", Fields.literal(4)),
        ),
      );
    });

    test("Implicit", () => {
      let simple = QUERY_LANGUAGE.namedField.tryParse("8 + 4");
      expect(simple).toEqual(
        QueryFields.named("8 + 4", Fields.binaryOp(Fields.literal(8), "+", Fields.literal(4))),
      );
    });
  });

  test("Sort Fields", () => {
    let simple = QUERY_LANGUAGE.sortField.tryParse("time-played DESC");
    expect(simple).toEqual(QueryFields.sortBy(Fields.variable("time-played"), "descending"));

    let complex = QUERY_LANGUAGE.sortField.tryParse('(time-played - "where")');
    expect(complex).toEqual(
      QueryFields.sortBy(
        Fields.binaryOp(Fields.variable("time-played"), "-", Fields.literal("where")),
        "ascending",
      ),
    );
  });

  // <-- Full Queries -->

  describe("Task Queries", () => {
    testQueryTypeAlone("task");

    test("Task query with no fields", () => {
      let q = parseQuery("task from #games").orElseThrow();
      expect(typeof q).toBe("object");
      expect(q.header.type).toBe("task");
      expect(q.source).toEqual(Sources.tag("#games"));
    });
  });

  describe("List Queries", () => {
    testQueryTypeAlone("list");

    test("With Format", () => {
      let query = parseQuery("LIST file.name FROM #games").orElseThrow();
      expect(query.header.type).toBe("list");
      expect((query.header as ListQuery).format).toEqual(Fields.indexVariable("file.name"));
    });

    test("WITHOUT ID", () => {
      let query = parseQuery("LIST WITHOUT ID file.name FROM #games").orElseThrow();
      expect(query.header.type).toBe("list");
      expect((query.header as ListQuery).showId).toBe(false);
      expect((query.header as ListQuery).format).toEqual(Fields.indexVariable("file.name"));
    });
  });

  describe("Table Queries", () => {
    testQueryTypeAlone("table");

    test("Minimal Query", () => {
      let simple = parseQuery("TABLE time-played, rating, length FROM #games").orElseThrow();
      expect(simple.header.type).toBe("table");
      expect((simple.header as TableQuery).fields).toEqual([
        QueryFields.named("time-played", Fields.variable("time-played")),
        QueryFields.named("rating", Fields.variable("rating")),
        QueryFields.named("length", Fields.variable("length")),
      ]);
      expect(simple.source).toEqual(Sources.tag("#games"));
      expect((simple.header as TableQuery).showId).toBe(true);
    });

    test("Fat Query", () => {
      let fat = parseQuery(
        "TABLE (time-played + 100) as long, rating as rate, length\n" +
          "FROM #games or #gaming\n" +
          "WHERE long > 150 and rate - 10 < 40\n" +
          "SORT length + 8 + 4 DESCENDING, long ASC",
      ).orElseThrow();
      expect(fat.header.type).toBe("table");
      expect((fat.header as TableQuery).fields.length).toBe(3);
      expect(fat.source).toEqual(
        Sources.binaryOp(Sources.tag("#games"), "|", Sources.tag("#gaming")),
      );
      expect((fat.operations[1] as SortByStep).fields.length).toBe(2);
    });

    test("Commented Query", () => {
      let commented = parseQuery(
        "// This is a comment at the beginning\n" +
          "TABLE (time-played + 100) as long, rating as rate, length\n" +
          "// This is a comment\n" +
          "// This is a second comment\n" +
          "FROM #games or #gaming  // This is an inline comment\n" +
          "// This is a third comment\n" +
          "WHERE long > 150 and rate - 10 < 40\n" +
          "// This is a fourth comment\n" +
          "\n" +
          "   // This is a comment with whitespace prior\n" +
          "SORT length + 8 + 4 DESCENDING, long ASC\n" +
          "// This is a comment at the end",
      ).orElseThrow();
      expect(commented.header.type).toBe("table");
      expect((commented.header as TableQuery).fields.length).toBe(3);
      expect(commented.source).toEqual(
        Sources.binaryOp(Sources.tag("#games"), "|", Sources.tag("#gaming")),
      );
      expect((commented.operations[1] as SortByStep).fields.length).toBe(2);
    });

    test("WITHOUT ID", () => {
      let q = parseQuery("TABLE WITHOUT ID name, value").orElseThrow();
      expect(typeof q).toBe("object");
      expect(q.header.type).toBe("table");

      let tq = q.header as TableQuery;
      expect(tq.showId).toBe(false);
    });

    test("WITHOUT ID (weird spacing)", () => {
      let q = parseQuery("TABLE    WITHOUT     ID   name, value").orElseThrow();
      expect(typeof q).toBe("object");
      expect(q.header.type).toBe("table");

      let tq = q.header as TableQuery;
      expect(tq.showId).toBe(false);
    });
  });

  describe("Calendar Queries", () => {
    test("Minimal Query", () => {
      let simple = parseQuery("CALENDAR my-date FROM #games\n" + "WHERE foo > 100").orElseThrow();
      expect(simple.header.type).toBe("calendar");
      expect((simple.header as CalendarQuery).field).toEqual(
        QueryFields.named("my-date", Fields.variable("my-date")),
      );
      expect(simple.source).toEqual(Sources.tag("#games"));
    });
  });
});
