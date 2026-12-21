/**
 * `engine.markdown`: markdown strings and a builder that JS Engine blocks return to have
 * markdown rendered in their place.
 *
 * Compatible with the JS Engine Obsidian plugin's markdown API
 * (https://github.com/mProjectsCode/obsidian-js-engine-plugin); written for quartz-dataview.
 */
import { renderMarkdownBlock } from "../markdown";
import type { Vault } from "../vault";

/** What markdown needs to render: the vault, for links. */
export interface MarkdownEnv {
  vault: Vault;
}

/** A string to be rendered as markdown. */
export class MarkdownString {
  constructor(
    public readonly content: string,
    private readonly env?: MarkdownEnv,
  ) {}

  async render(
    _app: unknown,
    element: HTMLElement,
    sourcePath: string,
    _component?: unknown,
  ): Promise<void> {
    if (!this.env) throw new Error("MarkdownString: no vault to render links against");
    renderMarkdownBlock(this.content, element, this.env.vault, sourcePath);
  }

  toString(): string {
    return this.content;
  }
}

export type MarkdownElementType = "LITERAL" | "NON_LITERAL";

export abstract class AbstractMarkdownElement {
  constructor(protected readonly env?: MarkdownEnv) {}

  abstract toString(): string;
  abstract getType(): MarkdownElementType;

  toMarkdown(): MarkdownString {
    return new MarkdownString(this.toString(), this.env);
  }
}

export abstract class AbstractMarkdownLiteral extends AbstractMarkdownElement {
  getType(): MarkdownElementType {
    return "LITERAL";
  }
}

/** Indent every line after the first of `text` with `prefix`. */
const continueLines = (text: string, prefix: string) => text.split("\n").join("\n" + prefix);

export class TextElement extends AbstractMarkdownLiteral {
  constructor(
    env: MarkdownEnv | undefined,
    public content: string,
    public bold = false,
    public cursive = false,
    public underline = false,
    public highlight = false,
  ) {
    super(env);
  }

  toString(): string {
    // Outermost first: underline, bold, italics, highlight.
    const marks: [string, string][] = [];
    if (this.underline) marks.push(["<u>", "</u>"]);
    if (this.bold) marks.push(["**", "**"]);
    if (this.cursive) marks.push(["*", "*"]);
    if (this.highlight) marks.push(["==", "=="]);
    const open = marks.map(([o]) => o).join("");
    const close = marks
      .map(([, c]) => c)
      .reverse()
      .join("");
    return open + this.content + close;
  }
}

export class CodeElement extends AbstractMarkdownLiteral {
  constructor(
    env: MarkdownEnv | undefined,
    public content: string,
  ) {
    super(env);
  }

  toString(): string {
    return "`" + this.content + "`";
  }
}

export type TableElementType = string | number | boolean | null | undefined;

export class TableElement extends AbstractMarkdownLiteral {
  public body: string[][];

  constructor(
    env: MarkdownEnv | undefined,
    public header: string[],
    body: TableElementType[][],
  ) {
    super(env);
    this.body = body.map((row) =>
      row.map((cell) => (cell === null || cell === undefined ? "" : String(cell))),
    );
  }

  toString(): string {
    const columns = this.header.length;
    if (this.body.length === 0 || columns === 0) return "";
    if (this.body.some((row) => row.length !== columns)) {
      throw new Error("Table rows do not all have the same number of columns as the header.");
    }
    const widths = this.header.map((h, i) =>
      Math.max(h.length, ...this.body.map((row) => row[i]!.length)),
    );
    const line = (cells: string[]) =>
      "|" + cells.map((cell, i) => " " + cell.padEnd(widths[i]!) + " |").join("") + "\n";
    return (
      line(this.header) +
      line(widths.map((w) => "-".repeat(w))) +
      this.body.map((row) => line(row)).join("")
    );
  }
}

export abstract class AbstractMarkdownElementContainer extends AbstractMarkdownElement {
  public markdownElements: AbstractMarkdownElement[] = [];

  getType(): MarkdownElementType {
    return "NON_LITERAL";
  }

  abstract allowElement(element: AbstractMarkdownElement): boolean;

  addElement(element: AbstractMarkdownElement): void {
    if (!(element instanceof AbstractMarkdownElement)) {
      throw new Error("addElement expects a markdown element");
    }
    if (!this.allowElement(element)) throw new Error("Element not allowed in container.");
    this.markdownElements.push(element);
  }

  protected children(separator: string, prefix = ""): string {
    return this.markdownElements.map((e) => continueLines(e.toString(), prefix)).join(separator);
  }

  private text(
    content: string,
    bold = false,
    cursive = false,
    underline = false,
    highlight = false,
  ) {
    this.addElement(
      new TextElement(this.env, String(content), bold, cursive, underline, highlight),
    );
    return this;
  }

  addText(text: string): this {
    return this.text(text);
  }
  addBoldText(text: string): this {
    return this.text(text, true);
  }
  addCursiveText(text: string): this {
    return this.text(text, false, true);
  }
  addUnderlinedText(text: string): this {
    return this.text(text, false, false, true);
  }
  addHighlightedText(text: string): this {
    return this.text(text, false, false, false, true);
  }
  addCode(text: string): this {
    this.addElement(new CodeElement(this.env, String(text)));
    return this;
  }

  private add<T extends AbstractMarkdownElement>(element: T): T {
    this.addElement(element);
    return element;
  }

  createParagraph(content: string): ParagraphElement {
    return this.add(new ParagraphElement(this.env, content));
  }
  createHeading(level: number, content: string): HeadingElement {
    return this.add(new HeadingElement(this.env, level, content));
  }
  createBlockQuote(): BlockQuoteElement {
    return this.add(new BlockQuoteElement(this.env));
  }
  createCallout(title: string, type: string, args = ""): CalloutElement {
    return this.add(new CalloutElement(this.env, title, type, args));
  }
  createCollapsibleCallout(
    title: string,
    type: string,
    args = "",
    collapsed = false,
  ): CalloutElement {
    return this.add(new CalloutElement(this.env, title, type, args, true, collapsed));
  }
  createCodeBlock(language: string, content: string): CodeBlockElement {
    return this.add(new CodeBlockElement(this.env, language, content));
  }
  createTable(header: string[], body: TableElementType[][]): TableElement {
    return this.add(new TableElement(this.env, header, body));
  }
  createList(ordered = false): ListElement {
    return this.add(new ListElement(this.env, ordered));
  }
  createOrderedList(): ListElement {
    return this.add(new ListElement(this.env, true));
  }
}

/** Containers that hold inline text only. */
abstract class InlineContainer extends AbstractMarkdownElementContainer {
  allowElement(element: AbstractMarkdownElement): boolean {
    return element.getType() === "LITERAL";
  }
}

export class HeadingElement extends InlineContainer {
  constructor(
    env: MarkdownEnv | undefined,
    public level: number,
    content: string,
  ) {
    super(env);
    this.addText(content);
  }

  toString(): string {
    return "#".repeat(this.level) + " " + this.children("");
  }
}

export class ParagraphElement extends InlineContainer {
  constructor(env: MarkdownEnv | undefined, content: string) {
    super(env);
    this.addText(content);
  }

  toString(): string {
    return this.children("");
  }
}

export class CodeBlockElement extends InlineContainer {
  constructor(
    env: MarkdownEnv | undefined,
    public language: string,
    content: string,
  ) {
    super(env);
    this.addText(content);
  }

  toString(): string {
    return "```" + this.language + "\n" + this.children("") + "\n```";
  }
}

export class BlockQuoteElement extends AbstractMarkdownElementContainer {
  allowElement(): boolean {
    return true;
  }

  toString(): string {
    return "> " + this.children("\n> \n> ", "> ");
  }
}

export class CalloutElement extends AbstractMarkdownElementContainer {
  constructor(
    env: MarkdownEnv | undefined,
    public title: string,
    public type: string,
    public args = "",
    public collapsible = false,
    public collapsed = false,
  ) {
    super(env);
  }

  allowElement(): boolean {
    return true;
  }

  toString(): string {
    const fold = this.collapsible ? (this.collapsed ? "-" : "+") : "";
    return (
      `> [!${this.type}|${this.args}]${fold} ${this.title}\n> ` + this.children("\n> \n> ", "> ")
    );
  }
}

export class ListElement extends AbstractMarkdownElementContainer {
  constructor(
    env: MarkdownEnv | undefined,
    public ordered = false,
  ) {
    super(env);
  }

  allowElement(): boolean {
    return true;
  }

  toString(): string {
    return this.markdownElements
      .map((element, i) => {
        const text = continueLines(element.toString(), "\t");
        if (element instanceof ListElement) return "\t" + text;
        return (this.ordered ? `${i + 1}. ` : "- ") + text;
      })
      .join("\n");
  }
}

export class MarkdownBuilder extends AbstractMarkdownElementContainer {
  allowElement(): boolean {
    return true;
  }

  toString(): string {
    return this.children("\n\n");
  }
}

/** `engine.markdown`. */
export class MarkdownAPI {
  constructor(private readonly env: MarkdownEnv) {}

  createBuilder(): MarkdownBuilder {
    return new MarkdownBuilder(this.env);
  }
  create(markdown: string): MarkdownString {
    if (typeof markdown !== "string") throw new Error("engine.markdown.create expects a string");
    return new MarkdownString(markdown, this.env);
  }
  createText(text: string): TextElement {
    return new TextElement(this.env, text);
  }
  createBoldText(text: string): TextElement {
    return new TextElement(this.env, text, true);
  }
  createCursiveText(text: string): TextElement {
    return new TextElement(this.env, text, false, true);
  }
  createUnderlinedText(text: string): TextElement {
    return new TextElement(this.env, text, false, false, true);
  }
  createHighlightedText(text: string): TextElement {
    return new TextElement(this.env, text, false, false, false, true);
  }
  createCode(text: string): CodeElement {
    return new CodeElement(this.env, text);
  }
  createParagraph(content: string): ParagraphElement {
    return new ParagraphElement(this.env, content);
  }
  createHeading(level: number, content: string): HeadingElement {
    return new HeadingElement(this.env, level, content);
  }
  createBlockQuote(): BlockQuoteElement {
    return new BlockQuoteElement(this.env);
  }
  createCallout(title: string, type: string, args = ""): CalloutElement {
    return new CalloutElement(this.env, title, type, args);
  }
  createCollapsibleCallout(
    title: string,
    type: string,
    args = "",
    collapsed = false,
  ): CalloutElement {
    return new CalloutElement(this.env, title, type, args, true, collapsed);
  }
  createCodeBlock(language: string, content: string): CodeBlockElement {
    return new CodeBlockElement(this.env, language, content);
  }
  createTable(header: string[], body: TableElementType[][]): TableElement {
    return new TableElement(this.env, header, body);
  }
  createList(ordered = false): ListElement {
    return new ListElement(this.env, ordered);
  }
  createOrderedList(): ListElement {
    return new ListElement(this.env, true);
  }
}
