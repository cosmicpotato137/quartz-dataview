/** Shared fixtures for the browser runtime tests: a small published site and placeholders. */
import { vi } from "vitest";
import { render } from "../src/client/runtime";
import { resolveOptions, runtimeOptions } from "../src/options";
import { DEFAULT_QUERY_SETTINGS, type IndexFile, type RuntimeConfig } from "../src/shared/types";

export const INDEX: IndexFile = {
  version: 1,
  pages: [
    {
      path: "Projects/Alpha.md",
      slug: "projects/alpha",
      title: "Alpha",
      frontmatter: {
        title: "Alpha",
        status: "active",
        started: "2024-03-01",
        rating: 4,
        related: "[[Beta]]",
        tags: ["project", "work/client"],
      },
      tags: ["project", "work/client"],
      links: ["projects/beta"],
      ctime: "2024-03-01T10:00:00.000Z",
      mtime: "2024-04-01T10:00:00.000Z",
      fields: { "Due Date": ["2024-05-01"] },
      lists: [
        {
          line: 10,
          lineCount: 1,
          list: 10,
          symbol: "-",
          text: "write docs [due:: 2024-05-02]",
          status: " ",
          section: "Tasks",
          fields: { due: ["2024-05-02"] },
        },
        { line: 11, lineCount: 1, list: 10, symbol: "-", text: "ship it", status: "x", parent: 10 },
      ],
    },
    {
      path: "Projects/Beta.md",
      slug: "projects/beta",
      title: "Beta",
      frontmatter: { title: "Beta", status: "done", rating: 2, tags: ["project"] },
      tags: ["project"],
    },
    {
      path: "Notes/Overview.md",
      slug: "notes/overview",
      frontmatter: { title: "Overview" },
      links: ["projects/alpha", "projects/beta"],
    },
    {
      path: "Secret/Locked.md",
      slug: "secret/locked",
      title: "Locked",
      tags: ["project"],
      restricted: true,
    },
  ],
  files: [
    "Scripts/someScript.js",
    "Scripts/helpers.js",
    "Scripts/card/view.js",
    "Scripts/card/view.css",
    "data/table.csv",
    "img/photo.png",
    "Scripts/widget.settings.json",
    "Scripts/appview.js",
  ],
};

export const FILES: Record<string, string> = {
  "/static/dataview/index.json": JSON.stringify(INDEX),
  "/scripts/somescript.js": `
    const rows = dv.pages('"Projects"').sort(p => p.file.name).map(p => [p.file.link, p.status]);
    dv.table(["Name", "Status"], rows);
  `,
  "/scripts/helpers.js": `function shout(s) { return s.toUpperCase(); }\ndv.paragraph(shout("hi"));`,
  "/scripts/card/view.js": `dv.el("div", "Card: " + input.name, { cls: "card" });`,
  "/scripts/card/view.css": `.card { color: red; }`,
  "/data/table.csv": "name,count\nfoo,3\nbar,5\n",
  "/scripts/widget.settings.json": JSON.stringify({ color: "blue" }),
  "/scripts/appview.js": `dv.paragraph(app.vault.getMarkdownFiles().length + " notes");`,
  "/static/contentIndex.json": JSON.stringify({
    "projects/alpha": { filePath: "Projects/Alpha.md", content: "Alpha has five words here" },
    "projects/beta": { filePath: "Projects/Beta.md", content: "Beta text" },
  }),
};

export const CONFIG: RuntimeConfig = {
  runtime: "static/dataview/runtime.js",
  index: "static/dataview/index.json",
  locale: "en-US",
  settings: DEFAULT_QUERY_SETTINGS,
  options: runtimeOptions(resolveOptions({})),
  obsidianShims: true,
  root: "https://example.com/",
};

export const fetchMock = vi.fn(async (input: string | URL) => {
  const url = new URL(String(input));
  const body = FILES[url.pathname];
  return body === undefined
    ? new Response("not found", { status: 404 })
    : new Response(body, { status: 200 });
});

/** Reset the page and serve the fixture site. */
export function setup() {
  vi.stubGlobal("fetch", fetchMock);
  document.body.innerHTML = "";
}

/** Create a placeholder like the transformer does. */
export function placeholder(
  code: string,
  path = "Projects/Alpha.md",
  kind: "dataviewjs" | "dataview" | "js-engine" = "dataviewjs",
  inline = false,
) {
  const el = document.createElement(inline ? "span" : "div");
  el.className = inline ? `${kind}-inline dataview` : `${kind}-block block-language-${kind}`;
  el.dataset.dvKind = kind;
  if (inline) el.dataset.dvInline = "";
  el.dataset.dvPath = path;
  el.dataset.dvSrc = code;
  document.body.appendChild(el);
  return el;
}

/** Render a DataviewJS placeholder like the transformer creates, return it. */
export async function run(code: string, path = "Projects/Alpha.md", page?: object, inline = false) {
  const el = document.createElement(inline ? "span" : "div");
  el.className = inline
    ? "dataviewjs-inline dataview"
    : "dataviewjs-block block-language-dataviewjs";
  el.dataset.dvKind = "dataviewjs";
  if (inline) el.dataset.dvInline = "";
  el.dataset.dvPath = path;
  el.dataset.dvSrc = code;
  if (page) el.dataset.dvPage = JSON.stringify(page);
  document.body.appendChild(el);
  await render([el], CONFIG);
  return el;
}

/** Render a placeholder of any kind and wait for everything it started (nested blocks). */
export async function runKind(
  kind: "dataviewjs" | "dataview" | "js-engine",
  code: string,
  { path = "Projects/Alpha.md", inline = false } = {},
) {
  const el = placeholder(code, path, kind, inline);
  await render([el], CONFIG);
  await settle();
  return el;
}

/** Wait until no placeholder is pending or running (nested ones run after their parent). */
export async function settle() {
  for (let i = 0; i < 50; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!document.querySelector('[data-dv-state="pending"], [data-dv-state="running"]')) return;
  }
}
