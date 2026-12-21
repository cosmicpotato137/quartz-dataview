// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { MarkdownBuilder } from "../src/client/js-engine/markdown";
import { MarkdownLink } from "../src/client/js-engine/engine";
import { runKind, settle, setup } from "./fixtures";

beforeEach(setup);

const engine = (code: string, path?: string) => runKind("js-engine", code, { path });

describe("```js-engine blocks", () => {
  it("renders returned markdown strings with links", async () => {
    const el = await engine(`return engine.markdown.create("**bold** [[Beta]]");`);
    expect(el.querySelector("strong")!.textContent).toBe("bold");
    expect(el.querySelector('a.internal[href="/projects/beta"]')!.textContent).toBe("Beta");
    expect(el.classList.contains("js-engine-execution-render-child")).toBe(true);
  });

  it("renders the markdown builder: headings, callouts, tables, lists", async () => {
    const el = await engine(`
      const b = engine.markdown.createBuilder();
      b.createHeading(2, "Report");
      b.createParagraph("Intro ").addBoldText("bold");
      const callout = b.createCollapsibleCallout("Details", "warning", "", true);
      callout.createParagraph("inside");
      b.createTable(["Name", "Rating"], [["Alpha", 4], ["Beta", null]]);
      const list = b.createList();
      list.addText("one");
      list.createList().addText("nested");
      return b;
    `);
    expect(el.querySelector("h2")!.textContent).toBe("Report");
    expect(el.querySelector("p strong")!.textContent).toBe("bold");
    const callout = el.querySelector("blockquote.callout.warning.is-collapsed[data-callout-fold]")!;
    expect(callout.querySelector(".callout-title-inner")!.textContent).toBe("Details");
    expect(callout.querySelector(".callout-content")!.textContent!.trim()).toBe("inside");
    expect([...el.querySelectorAll("tbody td")].map((td) => td.textContent)).toEqual([
      "Alpha",
      "4",
      "Beta",
      "",
    ]);
    expect(el.querySelector("ul > li > ul > li")!.textContent).toBe("nested");
  });

  it("renders strings as text, elements as themselves, other values as JSON", async () => {
    const text = await engine(`return "<b>not html</b>";`);
    expect(text.querySelector("b")).toBeNull();
    expect(text.textContent).toBe("<b>not html</b>");

    const element = await engine(`
      const div = document.createElement("div");
      div.className = "made";
      return div;
    `);
    expect(element.querySelector(":scope > div.made")).not.toBeNull();

    const json = await engine(`return { a: 1, b: [true] };`);
    expect(json.textContent).toBe('{"a":1,"b":[true]}');

    // Nothing returned: what the block wrote into `container` stays.
    const written = await engine(`container.createEl("span", { text: "kept" });`);
    expect(written.textContent).toBe("kept");
  });

  it("shows build and run errors as error callouts", async () => {
    const run = await engine(`throw new Error("boom");`);
    const callout = run.querySelector("blockquote.callout.js-engine-message-mod-error")!;
    expect(callout.getAttribute("data-callout")).toBe("danger");
    expect(callout.querySelector(".callout-title-inner")!.textContent).toBe("Failed to execute JS");
    expect(callout.querySelector("pre code")!.textContent).toContain("boom");

    const parse = await engine(`return (`);
    expect(parse.querySelector(".callout-title-inner")!.textContent).toBe("Failed to parse JS");
  });

  it("gives the block its file, metadata, app and obsidian", async () => {
    const el = await engine(`
      return [context.executionSource, context.file.basename, context.metadata.frontmatter.status,
        app.vault.getMarkdownFiles().length, typeof obsidian.Notice, component.containerEl === container].join("|");
    `);
    expect(el.textContent).toBe("markdown-code-block|Alpha|active|4|function|true");
  });

  it("queries the vault with engine.query and reaches Dataview through getPlugin", async () => {
    const el = await engine(`
      const names = engine.query.files(f => f.path.startsWith("Projects/") ? f.basename : undefined);
      const tagged = engine.query.filesWithMetadata((f, cache, tags) =>
        tags.includes("#project") ? f.basename : undefined);
      const out = engine.query.outgoingLinks(context.file).map(l => l.file.basename);
      const into = engine.query.incomingLinks(context.file).map(l => l.file.basename);
      const dv = engine.getPlugin("dataview").api;
      return [names, tagged, out, into, dv.pages('"Projects"').length].join(" / ");
    `);
    expect(el.textContent).toBe("Alpha,Beta / Alpha,Beta,Locked / Beta / Overview / 2");
  });

  it("runs Dataview code blocks inside returned markdown", async () => {
    const el = await engine(
      'return engine.markdown.create("Pages:\\n\\n```dataview\\nLIST FROM \\"Projects\\" SORT file.name\\n```");',
    );
    await settle();
    const list = el.querySelector(".block-language-dataview ul.list-view-ul")!;
    expect([...list.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["Alpha", "Beta"]);
  });

  it("re-renders reactive components on refresh", async () => {
    const el = await engine(`
      const counter = engine.reactive((n) => engine.markdown.create("count **" + n + "**"), 1);
      setTimeout(() => counter.refresh(2), 0);
      return counter;
    `);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(el.querySelector("strong")!.textContent).toBe("2");
  });

  it("renders returned messages and resolves prompts", async () => {
    const message = await engine(
      `return engine.message.createMessage("warning", "Careful", "Mind the gap");`,
    );
    expect(
      message.querySelector('blockquote.callout[data-callout="warning"] .callout-content p')!
        .textContent,
    ).toBe("Mind the gap");

    const el = await engine(`
      engine.prompt.button({ title: "Pick", buttons: [{ label: "A", value: 1 }, { label: "B", value: 2 }] })
        .then((value) => (container.dataset.answer = String(value)));
    `);
    const buttons = [
      ...document.querySelectorAll(".js-engine-modal button"),
    ] as HTMLButtonElement[];
    buttons.find((b) => b.textContent === "B")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(el.dataset.answer).toBe("2");
    expect(document.querySelector(".js-engine-modal")).toBeNull();
  });

  it("explains what the published site cannot do", async () => {
    const lib = await engine(`return engine.lib.itertools();`);
    expect(lib.textContent).toContain("not available on the published site");
    const missing = await engine(`return await engine.importJs("Scripts/nope.js");`);
    expect(missing.textContent).toContain("is not among the published files");
  });
});

describe("JS Engine markdown", () => {
  it("builds the same markdown text as JS Engine", () => {
    const b = new MarkdownBuilder();
    b.createHeading(1, "T");
    b.createParagraph("a").addCursiveText("b").addCode("c");
    b.createBlockQuote().createParagraph("q1\nq2");
    b.createCallout("Title", "note").createParagraph("x");
    b.createTable(["A", "Bee"], [["1", "2"]]);
    const list = b.createOrderedList();
    list.addText("one");
    list.addText("two");
    expect(b.toString()).toBe(
      [
        "# T",
        "a*b*`c`",
        "> q1\n> q2",
        "> [!note|] Title\n> x",
        "| A | Bee |\n| - | --- |\n| 1 | 2   |\n",
        "1. one\n2. two",
      ].join("\n\n"),
    );
  });

  it("parses wiki and markdown links", () => {
    expect(MarkdownLink.fromString("![[Note#Part|Alias]]")).toMatchObject({
      isEmbed: true,
      target: "Note",
      block: "Part",
      alias: "Alias",
      internal: true,
    });
    const external = MarkdownLink.fromString("[site](https://example.com)")!;
    expect(external.internal).toBe(false);
    expect(external.toString()).toBe("[site](https://example.com)");
    expect(MarkdownLink.fromString("plain")).toBeUndefined();
  });
});
