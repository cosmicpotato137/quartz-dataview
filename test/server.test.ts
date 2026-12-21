import { describe, expect, it } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkFrontmatter from "remark-frontmatter";
import remarkRehype from "remark-rehype";
import rehypeStringify from "rehype-stringify";
import { VFile } from "vfile";
import type { BuildCtx, ProcessedContent, QuartzPluginData } from "@quartz-community/types";
import { extractMetadata } from "../src/server/extract";
import { rehypeDataview, remarkDataview } from "../src/server/transformer";
import { buildIndex } from "../src/server/emitter";
import { resolveOptions } from "../src/options";
import { DataviewEmitter, DataviewTransformer } from "../src/index";

const NOTE = `---
title: Alpha
password: hunter2
---
# Overview

Status:: active
A sentence with an [rating:: 4] field.

\`\`\`js
const notAField = "x:: y";
\`\`\`

## Tasks

- [ ] write docs [due:: 2024-05-02] #docs
    - [x] outline \u2705 2024-04-30
- plain item with note:: hello
1. [-] cancelled ^block1

\`\`\`dataviewjs
eval(await dv.io.load("Scripts/someScript.js"));
\`\`\`

Inline: \`$= dv.current().file.name\` and normal \`code\`.
`;

const parse = (source: string) =>
  unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter, ["yaml"]).parse(source);

describe("extractMetadata", () => {
  const meta = extractMetadata(parse(NOTE), NOTE, { lists: true, fields: true });

  it("collects page-level inline fields, skipping code", () => {
    // Fields of plain (non-task) list items count for the page, as in Dataview.
    expect(meta.fields).toEqual({
      Status: ["active"],
      rating: ["4"],
      "plain item with note": ["hello"],
    });
  });

  it("collects list items and tasks with their structure", () => {
    const [docs, outline, plain, cancelled] = meta.lists!;
    expect(docs).toMatchObject({
      symbol: "-",
      status: " ",
      text: "write docs [due:: 2024-05-02] #docs",
      section: "Tasks",
      fields: { due: ["2024-05-02"] },
    });
    expect(outline).toMatchObject({
      status: "x",
      parent: docs!.line,
      fields: { completion: ["2024-04-30"] },
    });
    expect(plain!.status).toBeUndefined();
    expect(cancelled).toMatchObject({ symbol: "1.", status: "-", blockId: "block1" });
    expect(cancelled!.list).toBe(cancelled!.line);
  });
});

const fileFor = (source: string, data: Partial<QuartzPluginData>) => {
  const file = new VFile(source);
  file.data = data as QuartzPluginData;
  return file;
};

describe("transformer", () => {
  const opts = resolveOptions({});
  const process = async () => {
    const file = fileFor(NOTE, {
      relativePath: "Projects/Alpha.md" as never,
      slug: "projects/alpha" as never,
      frontmatter: { title: "Alpha", password: "hunter2", tags: ["project"] },
      links: ["projects/beta" as never],
    });
    const processor = unified()
      .use(remarkParse)
      .use(remarkGfm)
      .use(remarkFrontmatter, ["yaml"])
      .use(remarkDataview(opts))
      .use(remarkRehype)
      .use(rehypeDataview(opts))
      .use(rehypeStringify);
    const tree = await processor.run(processor.parse(file), file);
    return { html: processor.stringify(tree, file), file };
  };

  it("replaces dataviewjs blocks and inline queries with placeholders", async () => {
    const { html } = await process();
    expect(html).toContain(
      '<div class="dataviewjs-block block-language-dataviewjs" data-dv-kind="dataviewjs"',
    );
    expect(html).toContain('data-dv-path="Projects/Alpha.md"');
    expect(html).toContain("eval(await dv.io.load(&#x22;Scripts/someScript.js&#x22;));");
    expect(html).toContain(
      '<span class="dataviewjs-inline dataview" data-dv-kind="dataviewjs" data-dv-inline data-dv-path="Projects/Alpha.md" data-dv-src="dv.current().file.name"></span>',
    );
    expect(html).toContain("<code>code</code>");
    expect(html).not.toContain('language-dataviewjs"><code');
  });

  it("embeds the page record without the password", async () => {
    const { html, file } = await process();
    const attr = /data-dv-page="([^"]*)"/
      .exec(html)![1]!
      .replace(/&#x22;/g, '"')
      .replace(/&#x26;/g, "&");
    const record = JSON.parse(attr);
    expect(record.path).toBe("Projects/Alpha.md");
    expect(record.frontmatter.title).toBe("Alpha");
    expect(record.frontmatter.password).toBeUndefined();
    expect(html).not.toContain("hunter2");
    expect(file.data.dataview?.hasQueries).toBe(true);
  });

  const QUERIES = `---
title: Queries
---
\`\`\`dataview
TABLE rating FROM #project
\`\`\`

\`\`\`js-engine
return engine.markdown.create("*hi*");
\`\`\`

\`\`\`js-engine-debug
return 1;
\`\`\`

Inline: \`= this.rating\`, \`$= dv.current().rating\`, \`=\` and \`a = b\`.
`;

  const render = async (opts = resolveOptions({})) => {
    const file = fileFor(QUERIES, {
      relativePath: "Queries.md" as never,
      slug: "queries" as never,
      frontmatter: { title: "Queries" },
    });
    const processor = unified()
      .use(remarkParse)
      .use(remarkGfm)
      .use(remarkFrontmatter, ["yaml"])
      .use(remarkDataview(opts))
      .use(remarkRehype)
      .use(rehypeDataview(opts))
      .use(rehypeStringify);
    return processor.stringify(await processor.run(processor.parse(file), file), file);
  };

  it("replaces dataview and js-engine blocks and `= …` queries with placeholders", async () => {
    const html = await render();
    expect(html).toContain(
      '<div class="dataview-block block-language-dataview" data-dv-kind="dataview" data-dv-path="Queries.md" data-dv-src="TABLE rating FROM #project"',
    );
    expect(html).toContain(
      '<div class="js-engine-block block-language-js-engine" data-dv-kind="js-engine" data-dv-path="Queries.md"',
    );
    expect(html).toContain(
      '<div class="js-engine-block block-language-js-engine-debug" data-dv-kind="js-engine"',
    );
    expect(html).toContain(
      '<span class="dataview-inline dataview" data-dv-kind="dataview" data-dv-inline data-dv-path="Queries.md" data-dv-src="this.rating"></span>',
    );
    expect(html).toContain('data-dv-kind="dataviewjs" data-dv-inline');
    // A bare prefix, or code that merely contains it, stays code.
    expect(html).toContain("<code>=</code> and <code>a = b</code>");
    // The page record is attached once, to the first placeholder.
    expect(html.match(/data-dv-page=/g)).toHaveLength(1);
    expect(html.indexOf("data-dv-page=")).toBeLessThan(html.indexOf("js-engine-block"));
  });

  it("leaves disabled languages as code", async () => {
    const html = await render(
      resolveOptions({ enableDataview: false, enableJsEngine: false, enableInlineDataview: false }),
    );
    expect(html).toContain('<pre><code class="language-dataview">');
    expect(html).toContain('<pre><code class="language-js-engine">');
    expect(html).toContain("<code>= this.rating</code>");
    expect(html).toContain('data-dv-kind="dataviewjs"');
  });

  it("exports separate transformer and emitter factories", () => {
    const t = DataviewTransformer({});
    const e = DataviewEmitter({});
    expect("markdownPlugins" in t && !("emit" in t)).toBe(true);
    expect("emit" in e && !("markdownPlugins" in e) && !("externalResources" in e)).toBe(true);
  });
});

describe("emitter index", () => {
  const ctx = {
    argv: { output: "public" },
    cfg: { configuration: {}, plugins: { pageTypes: [{ fileExtensions: [".canvas"] }] } },
    allFiles: [
      "Projects/Alpha.md",
      "Hidden/Unlisted.md",
      "Secret/Locked.md",
      "Secret/Stealth.md",
      "Scripts/someScript.js",
      "Board.canvas",
      "img/a.png",
    ],
  } as unknown as BuildCtx;

  const content = (data: Partial<QuartzPluginData>): ProcessedContent => [
    { type: "root", children: [] },
    fileFor("", data),
  ];

  const pages: ProcessedContent[] = [
    content({
      relativePath: "Projects/Alpha.md" as never,
      slug: "projects/alpha" as never,
      frontmatter: { title: "Alpha", secret: "s", tags: ["project"] },
      dataview: { fields: { Status: ["active"] }, size: 10 },
      dates: {
        created: new Date("2024-01-01"),
        modified: new Date("2024-02-01"),
        published: new Date(),
      },
    }),
    content({
      relativePath: "Hidden/Unlisted.md" as never,
      slug: "hidden/unlisted" as never,
      frontmatter: { title: "Unlisted" },
      unlisted: true,
    }),
    content({
      relativePath: "Secret/Locked.md" as never,
      slug: "secret/locked" as never,
      frontmatter: { title: "Locked", password: "pw", topic: "private", tags: ["project"] },
      dataview: { fields: { note: ["inside"] } },
      encrypted: true,
    }),
    // A virtual page (tag listing) generated by a page type: not a note.
    content({
      relativePath: "tags/project.md" as never,
      slug: "tags/project" as never,
      frontmatter: { title: "project" },
    }),
    content({
      relativePath: "Secret/Stealth.md" as never,
      slug: "secret/stealth" as never,
      frontmatter: { title: "Stealth" },
      stealth: true,
    }),
  ];

  it("publishes listed pages, restricts encrypted ones, drops excluded properties", () => {
    const index = buildIndex(ctx, pages, resolveOptions({ excludeProperties: ["secret"] }));
    expect(index.pages.map((p) => p.path)).toEqual(["Projects/Alpha.md", "Secret/Locked.md"]);

    const alpha = index.pages[0]!;
    expect(alpha.frontmatter).toEqual({ title: "Alpha", tags: ["project"] });
    expect(alpha.fields).toEqual({ Status: ["active"] });
    expect(alpha.ctime).toBe("2024-01-01T00:00:00.000Z");

    const locked = index.pages[1]!;
    expect(locked).toEqual({
      path: "Secret/Locked.md",
      slug: "secret/locked",
      title: "Locked",
      tags: ["project"],
      restricted: true,
    });
    expect(JSON.stringify(index)).not.toContain("pw");
    expect(JSON.stringify(index)).not.toContain("inside");
  });

  it("lists published non-markdown files", () => {
    const index = buildIndex(ctx, pages, resolveOptions({}));
    expect(index.files).toEqual(["Scripts/someScript.js", "img/a.png"]);
  });

  it("can include unlisted pages", () => {
    const index = buildIndex(ctx, pages, resolveOptions({ includeUnlisted: true }));
    expect(index.pages.map((p) => p.path)).toContain("Hidden/Unlisted.md");
  });
});
