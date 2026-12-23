# quartz-dataview

Runs [Obsidian Dataview](https://blacksmithgu.github.io/obsidian-dataview/) and
[JS Engine](https://github.com/mProjectsCode/obsidian-js-engine-plugin) on a Quartz v5 site, so
these render on the published pages the way they do in Obsidian:

- ` ```dataview ` blocks (DQL: `TABLE`, `LIST`, `TASK`, `CALENDAR`) and inline `` `= …` `` queries;
- ` ```dataviewjs ` blocks and inline `` `$= …` `` queries, including scripts kept in the vault;
- ` ```js-engine ` (and ` ```js-engine-debug `) blocks.

````markdown
```dataview
TABLE status, rating FROM #project WHERE status != "done" SORT rating DESC
```

Rated `= this.rating` out of 5.

```dataviewjs
eval(await dv.io.load("Scripts/someScript.js"));
```

```js-engine
const dv = engine.getPlugin("dataview").api;
return engine.markdown.create(dv.markdownList(dv.pages("#project").file.link));
```
````

## Installation

Push this folder to its own GitHub repository (with `dist/` committed), then add it to
`quartz.config.yaml` (or `quartz.config.default.yaml`):

```yaml
plugins:
  - source: "github:<you>/quartz-dataview#main"
    enabled: true
```

and run `npx quartz plugin install --from-config` (or `npx quartz plugin add github:<you>/quartz-dataview`).

The plugin must run after `crawl-links` (it reads each page's links) and before `encrypted-pages`
(so DataviewJS on a protected page is encrypted with it). Its default order, `100`, does both.

## How it works

- **At build time** each block or inline query becomes an empty placeholder that keeps the
  source, and the plugin writes `static/dataview/index.json`: every published note's frontmatter,
  tags, aliases, outgoing links, dates, inline fields (`key:: value`) and list items / tasks, plus
  the list of published non-markdown files.
- **In the browser** a 2 KB loader on every page checks for placeholders. Only when it finds
  some does it load the runtime (`static/dataview/runtime-<hash>.js`, about 87 KB gzipped,
  cached), which runs each query against the index. Queries re-run on SPA navigation, in hover
  previews, and after an encrypted page is unlocked.
- `dv.io.load`, `dv.io.csv`, `dv.view`, `FROM csv(…)` and `engine.importJs` fetch the files Quartz
  publishes from the vault, so `Scripts/someScript.js` is loaded from `/scripts/somescript.js`.

Results are computed when the page is viewed, so `date(today)` is the visitor's today.

## Dataview queries (DQL)

The query language is a port of Dataview's own parser and engine, and it passes Dataview's test
suite for expressions, functions and query parsing.

- Query types: `TABLE` (with `AS` names and `WITHOUT ID`), `LIST` (with a format expression),
  `TASK` (nested subtasks, grouped or not) and `CALENDAR` (a month view with a dot per page).
- Clauses: `FROM`, `WHERE`, `SORT … ASC/DESC`, `GROUP BY … AS`, `FLATTEN … AS`, `LIMIT`, in any
  order and repeated, and `//` comments.
- Sources: `#tag` (with subtags), `"folder"`, `[[link]]` (pages linking to it),
  `outgoing([[link]])`, `csv("file.csv")`, combined with `and`, `or`, `-` and parentheses.
- Expressions: arithmetic, comparison, `and`/`or`, `!`, lists, objects, lambdas
  (`(x) => x.rating`), `date(today)`, `dur(1 week)`, `this` (the current page), `row`, and
  indexing through links (`[[Note]].status`, `file.outlinks.status`). Every Dataview function is
  available: `dateformat`, `contains`, `filter`, `map`, `reduce`, `regexreplace`, `choice`, …
- Inline queries `` `= this.file.mtime` `` render in place, like inline JS queries.
- From JavaScript: `dv.query`, `dv.tryQuery`, `dv.queryMarkdown`, `dv.execute`, `dv.evaluate`,
  `dv.tryEvaluate` and `dv.func.*` work. Dataview's plugin API is also available as the global
  `DataviewAPI` and as `app.plugins.plugins.dataview.api` (or `engine.getPlugin("dataview").api`).

Errors use Dataview's messages (`Dataview: PARSING FAILED …`, `Every row during operation
'where' failed …`), so queries that fail in Obsidian fail the same way here.

## JS Engine

A ` ```js-engine ` block runs as the body of an async function with `app`, `engine`,
`component`, `context` (`context.file`, `context.metadata`), `container` and `obsidian` in scope,
and what it returns is rendered in its place: markdown (`engine.markdown.create(…)` or a
builder), an HTML element, a message, a reactive component, or a string (as text). Other values
are shown as JSON, and errors as an error callout.

- `engine.markdown`: `create`, `createBuilder` and the element builders (headings, paragraphs,
  text styles, callouts, block quotes, code blocks, tables, lists).
- `engine.query`: `files`, `filesWithMetadata`, `incomingLinks`, `outgoingLinks`.
- `engine.reactive(fn, …args)` with `refresh(…args)`; `engine.message.createMessage`;
  `engine.prompt` (`button`, `confirm`, `yesNo`, `text`, `textarea`, `number`, `suggester`) as
  simple modals.
- `engine.importJs(path)` imports a published `.js` file as an ES module. Its own relative imports
  resolve against the published (lowercased, slugified) URLs.
- `engine.getPlugin("dataview")` and `engine.getPlugin("js-engine")`, `engine.parseLink`,
  `engine.resolveLinkToTFile`, `engine.getObsidianModule`, and `engine.internal`
  (`execute`, `executeCustom`, `createRenderer`, `executeFile`, `getContextFor…`).

The JS Engine support is written for this plugin against JS Engine's documented API; no code is
taken from JS Engine (which is GPL-3.0).

## Markdown rendered by scripts

Strings that queries and scripts render are markdown, as in Obsidian: `[[wikilinks]]`,
`![[image embeds]]`, `#tags` (linked to Quartz tag pages), `==highlights==`, tables, and callouts
(with Quartz's callout markup, so the theme styles them; collapsible ones toggle). Code blocks
and inline queries inside that markdown run too, so a script can render a ` ```dataview ` block.

## DataviewJS API

- Queries: `dv.pages(source)`, `dv.pagePaths`, `dv.page`, `dv.current`, with sources `#tag`,
  `"folder"`, `[[link]]`, `outgoing([[link]])`, `and`/`or`, `-` negation and parentheses.
- Page objects: frontmatter and inline fields (with canonical keys such as `due-date`), `file.name`,
  `path`, `folder`, `link`, `tags`, `etags`, `aliases`, `inlinks`, `outlinks`, `ctime`/`cday`,
  `mtime`/`mday`, `day`, `size`, `frontmatter`, `lists`, `tasks`. Strings that look like dates,
  durations or `[[links]]` become Luxon dates, durations and links, as in Dataview.
- Rendering: `dv.el`, `header`, `paragraph`, `span`, `list`, `table`, `taskList`, `view`, plus
  `markdownTable` / `markdownList` / `markdownTaskList`.
- Data: `DataArray` with swizzling (`dv.pages().file.name`), `where`, `sort`, `groupBy`, `groupIn`,
  `distinct`, `flatMap`, `expand`, `sum`, …; `dv.array`, `dv.date`, `dv.duration`, `dv.fileLink`,
  `dv.sectionLink`, `dv.blockLink`, `dv.compare`, `dv.equal`, `dv.parse`, `dv.literal`, `dv.luxon`,
  `dv.io.load`, `dv.io.csv`, `dv.io.normalize`, and `dv.func`.
- Queries: see [Dataview queries](#dataview-queries-dql).
- Obsidian's DOM helpers that scripts commonly use: `el.createEl`, `createDiv`, `createSpan`,
  `empty`, `setText`, `addClass`, `setAttr`, `onNodeInserted`, global `createEl`,
  `"…".contains`, `[].first()`, …

Output uses Dataview's markup and class names (`table-view-table`, `task-list-item`, …), styled
with the Quartz theme variables.

## Obsidian compatibility

DataviewJS and JS Engine in Obsidian run next to the Obsidian app, and vault scripts use it
freely. With `obsidianShims` (on by default) the published site provides a read-only stand-in:

- **`app`** (global, also `dv.app`):
  - `app.vault`: `getAbstractFileByPath`, `getFileByPath`, `getMarkdownFiles`, `getFiles`,
    `getRoot`, `read`/`cachedRead`, `getResourcePath`, `TFile.stat` (Quartz's dates).
    Reading a file fetches it. Reading a note returns its **published plain text** (from
    Quartz's search index), since note sources are not published.
  - `app.vault.adapter`: `exists`, `read`, `stat`, `list`, and `write`/`append`/`remove`, which
    keep data in the visitor's **localStorage**. A script's settings or cache file therefore
    persists per browser, layered over the published copy.
  - `app.metadataCache`: `getFileCache` (frontmatter, tags, links, list items),
    `getFirstLinkpathDest`, `fileToLinktext`, `getTags`, `resolvedLinks`.
  - `app.workspace`: `getLeaf().openFile(file)` and `openLinkText` navigate to the page.
    `getActiveFile` returns the current page.
  - `app.fileManager.processFrontMatter` runs the callback on a copy and saves nothing.
    `vault.create`/`modify`/`delete`/… reject: the site is read-only.
  - `app.plugins.getPlugin("dataview")` / `getPlugin("js-engine")` return the APIs above; other
    plugins are absent. `app.internalPlugins` is empty.
- **`Notice`** shows a toast.
- **`moment`** (global, and `obsidian.moment`): moment.js, as Obsidian bundles it. Only the
  English locale is included.
- **Names Dataview's bundle puts in scope** for `eval`'d code in Obsidian: `DateTime`, `Duration`,
  `Interval` and the other luxon classes, `Link`, `Values`, `Widgets`, `Groupings`, `DataArray`,
  and `obsidian` (`Notice`, `TFile`, `TFolder`, `Component`,
  `MarkdownRenderer.render`/`renderMarkdown`, `Platform`, `normalizePath`, `moment`,
  `requestUrl`, `sanitizeHTMLToDom`, `getAllTags`, `debounce`). As in Obsidian, these scope names reach
  blocks and `eval`'d scripts but not `dv.view` scripts, which see only globals such as `app`.
- **Obsidian's CSS variables** (`--text-muted`, `--background-primary`,
  `--interactive-accent`, …) map onto Quartz's colours, so inline styles written for Obsidian
  follow the site theme and dark mode.

## Not supported

- Writing to the vault, and other plugins' APIs (e.g. `window.renderChart` from the
  Charts plugin). With `obsidianShims: false`, `dv.app` and JS Engine's `app` / `obsidian`
  throw an explanatory error.
- Loading notes' markdown with `dv.io.load` (Quartz does not publish note sources) or any file
  under `ignorePatterns`.
- Interactive task checkboxes (they render read-only), and live refresh when notes change.
- `engine.lib` (JS Engine's bundled parsinom and itertools), JS Engine startup scripts and the
  `js-engine-debug` stats button. Messages that are not returned go to the browser console.
- Output is built in the browser, so it is not in the search index, RSS or page descriptions.

Smaller differences: tags come from Quartz, which lowercases them and replaces spaces;
`file.ctime`/`mtime` use Quartz's dates (frontmatter, git or filesystem, per
`created-modified-date`); `CALENDAR` draws its own month view rather than Obsidian's calendar
widget; `dv.execute` appends its result instead of replacing the block's earlier output.

## Privacy

`index.json` is public and lists every published page's frontmatter, so keep secrets out of it:

- `password` (the `encrypted-pages` field) is never written.
- `excludeProperties` drops more keys.
- Pages with `unlisted: true` are left out (`includeUnlisted: true` lists them). Their own
  queries still get `dv.current()` and `this`.
- Encrypted pages are listed with only name, tags, aliases, links and dates. Blocks on them are
  encrypted along with the page and see full data once it is unlocked.

## Options

| Option                    | Default                  | Description                                                              |
| ------------------------- | ------------------------ | ------------------------------------------------------------------------ |
| `enableDataview`          | `true`                   | Run ` ```dataview ` (DQL) blocks.                                        |
| `enableInlineDataview`    | `true`                   | Evaluate inline code that starts with `inlineQueryPrefix`.               |
| `inlineQueryPrefix`       | `=`                      | Prefix of inline DQL queries.                                            |
| `enableDataviewJs`        | `true`                   | Run DataviewJS blocks and inline JS queries.                             |
| `dataviewJsKeyword`       | `dataviewjs`             | Code block language of DataviewJS blocks.                                |
| `enableInlineDataviewJs`  | `true`                   | Evaluate inline code that starts with `inlineJsQueryPrefix`.             |
| `inlineJsQueryPrefix`     | `$=`                     | Prefix of inline JS queries.                                             |
| `enableJsEngine`          | `true`                   | Run ` ```js-engine ` and ` ```js-engine-debug ` blocks.                  |
| `includeUnlisted`         | `false`                  | Include `unlisted` pages in `dv.pages()` and queries.                    |
| `excludeProperties`       | `[]`                     | Frontmatter keys to keep out of the public index (`password` always).    |
| `indexLists`              | `true`                   | Index list items and tasks (`file.lists`, `file.tasks`).                 |
| `indexInlineFields`       | `true`                   | Index `key:: value` inline fields.                                       |
| `obsidianShims`           | `true`                   | Provide Obsidian's DOM helpers, a read-only `app`, `Notice`, `obsidian`. |
| `renderNullAs`            | `\-`                     | Markdown shown for empty values.                                         |
| `warnOnEmptyResult`       | `true`                   | Show a box for empty tables, lists and task lists.                       |
| `showResultCount`         | `true`                   | Show the row count in the first table header.                            |
| `defaultDateFormat`       | `MMMM dd, yyyy`          | Luxon format for dates.                                                  |
| `defaultDateTimeFormat`   | `h:mm a - MMMM dd, yyyy` | Luxon format for date-times.                                             |
| `maxRecursiveRenderDepth` | `4`                      | How deep nested values are rendered.                                     |
| `tableIdColumnName`       | `File`                   | Name of the first column of `TABLE` queries.                             |

## Development

```bash
npm install
npm run check   # typecheck, lint, format, tests
npm run build   # writes dist/; commit it
```

## License

MIT. The value model, `DataArray`, rendering, metadata parsing and the query language (parser,
engine and functions) are ported from
[obsidian-dataview](https://github.com/blacksmithgu/obsidian-dataview) (MIT, © Michael Brenan);
see `LICENSE`. `test/dataview-upstream.test.ts` runs Dataview's own tests against the port. JS
Engine support is an independent implementation of
[JS Engine](https://github.com/mProjectsCode/obsidian-js-engine-plugin)'s API.
