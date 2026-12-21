import { describe, expect, it } from "vitest";
import { DateTime, Duration } from "luxon";
import {
  extractTags,
  parseDate,
  parseDuration,
  parseEmbedLink,
  parseFrontmatter,
  parseInlineValue,
} from "../src/client/parse";
import { parseSource } from "../src/client/dql/parse";
import { canonicalizeVarName, normalizeHeaderForLink } from "../src/client/normalize";
import { Link } from "../src/client/value";

describe("dates", () => {
  it("parses full and partial ISO dates", () => {
    expect(parseDate("2024-03-01")?.toISODate()).toBe("2024-03-01");
    expect(parseDate("2024-03")?.toISODate()).toBe("2024-03-01");
    expect(parseDate("2024-03-01T10:30")?.toFormat("HH:mm")).toBe("10:30");
    expect(parseDate("2024-03-01T10:30:15Z")?.zoneName).toBe("UTC");
  });

  it("rejects anything that is not entirely a date", () => {
    expect(parseDate("2024-03-01 meeting")).toBeUndefined();
    expect(parseDate("March 1")).toBeUndefined();
    // Dataview only accepts a zone after seconds.
    expect(parseDate("2024-03-01T10:30Z")).toBeUndefined();
  });
});

describe("durations", () => {
  it("parses units, compact and comma forms", () => {
    expect(parseDuration("3 days")?.as("days")).toBe(3);
    expect(parseDuration("1hr30min")?.as("minutes")).toBe(90);
    expect(parseDuration("1 day, 2 hours")?.as("hours")).toBe(26);
  });

  it("rejects plain numbers and words", () => {
    expect(parseDuration("5")).toBeUndefined();
    expect(parseDuration("3 messages")).toBeUndefined();
  });
});

describe("values", () => {
  it("parses links with display and subpaths", () => {
    const link = parseEmbedLink("[[Folder/Note#Some Heading|shown]]")!;
    expect(link.path).toBe("Folder/Note");
    expect(link.type).toBe("header");
    expect(link.subpath).toBe("Some Heading");
    expect(link.display).toBe("shown");
    expect(parseEmbedLink("![[pic.png]]")?.embed).toBe(true);
  });

  it("parses inline field values like Dataview", () => {
    expect(parseInlineValue("5")).toBe(5);
    expect(parseInlineValue("true")).toBe(true);
    expect(parseInlineValue("")).toBeNull();
    expect(parseInlineValue("done")).toBe("done");
    expect(parseInlineValue('"quoted"')).toBe("quoted");
    expect(parseInlineValue("1st place")).toBe("1st place");
    const list = parseInlineValue("[[A]], [[B]]") as Link[];
    expect(list.map((l) => l.path)).toEqual(["A", "B"]);
    expect(DateTime.isDateTime(parseInlineValue("2024-01-02"))).toBe(true);
    expect(Duration.isDuration(parseInlineValue("2 weeks"))).toBe(true);
  });

  it("converts frontmatter strings to dates, durations and links", () => {
    const fm = parseFrontmatter({
      date: "2024-01-02",
      length: "2 hours",
      related: "[[Other]]",
      name: "plain",
      nested: { list: ["[[X]]", 3] },
    }) as Record<string, any>;
    expect(DateTime.isDateTime(fm.date)).toBe(true);
    expect(Duration.isDuration(fm.length)).toBe(true);
    expect(fm.related).toBeInstanceOf(Link);
    expect(fm.name).toBe("plain");
    expect(fm.nested.list[0]).toBeInstanceOf(Link);
    expect(fm.nested.list[1]).toBe(3);
  });
});

describe("names", () => {
  it("canonicalises keys and headers", () => {
    expect(canonicalizeVarName("Due Date")).toBe("due-date");
    expect(canonicalizeVarName("Some  **Key**")).toBe("some-key");
    expect(normalizeHeaderForLink("Hello,  World!")).toBe("Hello World");
  });

  it("extracts tags", () => {
    expect([...extractTags("a #one and #two/three, not#this")]).toEqual([
      "#one",
      "#two/three",
      "#this",
    ]);
  });
});

describe("sources", () => {
  it("parses atoms", () => {
    expect(parseSource("#project")).toEqual({ type: "tag", tag: "#project" });
    expect(parseSource('"Projects/Active"')).toEqual({ type: "folder", folder: "Projects/Active" });
    expect(parseSource("[[Note]]")).toEqual({ type: "link", file: "Note", direction: "incoming" });
    expect(parseSource("outgoing([[Note]])")).toEqual({
      type: "link",
      file: "Note",
      direction: "outgoing",
    });
  });

  it("parses boolean combinations left to right", () => {
    expect(parseSource('#a and -"Archive" or #b')).toEqual({
      type: "binaryop",
      op: "|",
      left: {
        type: "binaryop",
        op: "&",
        left: { type: "tag", tag: "#a" },
        right: { type: "negate", child: { type: "folder", folder: "Archive" } },
      },
      right: { type: "tag", tag: "#b" },
    });
    expect(parseSource("(#a | #b) & #c").type).toBe("binaryop");
  });

  it("rejects malformed sources", () => {
    expect(() => parseSource("#a and")).toThrow();
    expect(() => parseSource("Projects")).toThrow();
  });
});
