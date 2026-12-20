# quartz-dataview

Runs [Obsidian Dataview](https://blacksmithgu.github.io/obsidian-dataview/)'s JavaScript API on a
Quartz v5 site: ` ```dataviewjs ` blocks and inline `` `$= …` `` queries render on the published
pages the way they do in Obsidian, including scripts kept in the vault:

````markdown
```dataviewjs
eval(await dv.io.load("Scripts/someScript.js"));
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

- **At build time** each DataviewJS block becomes an empty placeholder that keeps the source,
  and the plugin writes `static/dataview/index.json`: every published note's frontmatter, tags,
  aliases, outgoing links, dates, inline fields (`key:: value`) and list items / tasks, plus the
  list of published non-markdown files.
- **In the browser** a 2 KB loader on every page checks for placeholders. Only when it finds
  some does it load the runtime (`static/dataview/runtime-<hash>.js`, about 63 KB gzipped,
  cached), which evaluates each block with a `dv` object like Dataview's. Blocks re-run on SPA
  navigation, in hover previews, and after an encrypted page is unlocked.
- `dv.io.load`, `dv.io.csv` and `dv.view` fetch the files Quartz publishes from the vault, so
  `Scripts/someScript.js` is loaded from `/scripts/somescript.js`.

Code runs exactly as Dataview runs it: `this` and `dv` are the API, and the script is evaluated in
strict mode, so declarations made inside an `eval`'d script stay local to that `eval` (the same as in
Obsidian).

## Supported API

- Queries: `dv.pages(source)`, `dv.pagePaths`, `dv.page`, `dv.current`, with sources `#tag`,
  `"folder"`, `[[link]]`, `outgoing([[link]])`, `and`/`or`, `-` negation and parentheses.
- Page objects: frontmatter and inline fields (with canonical keys such as `due-date`), `file.name`,
  `path`, `folder`, `link`, `tags`, `etags`, `aliases`, `inlinks`, `outlinks`, `ctime`/`cday`,
  `mtime`/`mday`, `day`, `size`, `frontmatter`, `lists`, `tasks`. Strings that look like dates,
  durations or `[[links]]` become Luxon dates, durations and links, as in Dataview.
- Rendering: `dv.el`, `header`, `paragraph`, `span`, `list`, `table`, `taskList`, `view`, plus
  `markdownTable` / `markdownList` / `markdownTaskList`. Strings render as markdown, including
  `[[wikilinks]]`, `![[image embeds]]`, `#tags` (linked to Quartz tag pages), `==highlights==`.
- Data: `DataArray` with swizzling (`dv.pages().file.name`), `where`, `sort`, `groupBy`, `groupIn`,
  `distinct`, `flatMap`, `expand`, `sum`, …; `dv.array`, `dv.date`, `dv.duration`, `dv.fileLink`,
  `dv.sectionLink`, `dv.blockLink`, `dv.compare`, `dv.equal`, `dv.parse`, `dv.literal`, `dv.luxon`,
  `dv.io.load`, `dv.io.csv`, `dv.io.normalize`, and a subset of `dv.func`.
- Obsidian's DOM helpers that scripts commonly use: `el.createEl`, `createDiv`, `createSpan`,
  `empty`, `setText`, `addClass`, `setAttr`, global `createEl`, `"…".contains`, `[].first()`, …

Output uses Dataview's markup and class names (`table-view-table`, `task-list-item`, …), styled
with the Quartz theme variables.

## Obsidian compatibility

DataviewJS in Obsidian runs next to the Obsidian app, and vault scripts use it freely. With
`obsidianShims` (on by default) the published site provides a read-only stand-in:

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
  - `app.plugins` / `app.internalPlugins` exist but are empty.
- **`Notice`** shows a toast.
- **Names Dataview's bundle puts in scope** for `eval`'d code in Obsidian: `DateTime`, `Duration`,
  `Interval` and the other luxon classes, `Link`, `Values`, `Widgets`, `Groupings`, `DataArray`,
  and `obsidian` (`Notice`, `TFile`, `TFolder`, `Component`,
  `MarkdownRenderer.render`/`renderMarkdown`, `Platform`, `normalizePath`, `requestUrl`,
  `sanitizeHTMLToDom`, `getAllTags`, `debounce`). As in Obsidian, these scope names reach
  blocks and `eval`'d scripts but not `dv.view` scripts, which see only globals such as `app`.
- **Obsidian's CSS variables** (`--text-muted`, `--background-primary`,
  `--interactive-accent`, …) map onto Quartz's colours, so inline styles written for Obsidian
  follow the site theme and dark mode.

## Not supported

- DQL: ` ```dataview ` blocks stay as code blocks; `dv.query`, `dv.execute` and `dv.evaluate` report
  that DQL is unavailable.
- Writing to the vault, `moment`, and other plugins' APIs (e.g. `window.renderChart` from the
  Charts plugin). With `obsidianShims: false`, `dv.app` throws an explanatory error.
- Loading notes' markdown with `dv.io.load` (Quartz does not publish note sources) or any file
  under `ignorePatterns`.
- Interactive task checkboxes (they render read-only).
- Output is built in the browser, so it is not in the search index, RSS or page descriptions.

Smaller differences: tags come from Quartz, which lowercases them and replaces spaces;
`file.ctime`/`mtime` use Quartz's dates (frontmatter, git or filesystem, per
`created-modified-date`).

## Privacy

`index.json` is public and lists every published page's frontmatter, so keep secrets out of it:

- `password` (the `encrypted-pages` field) is never written.
- `excludeProperties` drops more keys.
- Pages with `unlisted: true` are left out (`includeUnlisted: true` lists them). Their own blocks
  still get `dv.current()`.
- Encrypted pages are listed with only name, tags, aliases, links and dates. Blocks on them are
  encrypted along with the page and see full data once it is unlocked.

## Options

| Option                    | Default                  | Description                                                              |
| ------------------------- | ------------------------ | ------------------------------------------------------------------------ |
| `dataviewJsKeyword`       | `dataviewjs`             | Code block language of DataviewJS blocks.                                |
| `enableInlineDataviewJs`  | `true`                   | Evaluate inline code that starts with the prefix below.                  |
| `inlineJsQueryPrefix`     | `$=`                     | Prefix of inline JS queries.                                             |
| `includeUnlisted`         | `false`                  | Include `unlisted` pages in `dv.pages()`.                                |
| `excludeProperties`       | `[]`                     | Frontmatter keys to keep out of the public index (`password` always).    |
| `indexLists`              | `true`                   | Index list items and tasks (`file.lists`, `file.tasks`).                 |
| `indexInlineFields`       | `true`                   | Index `key:: value` inline fields.                                       |
| `obsidianShims`           | `true`                   | Provide Obsidian's DOM helpers, a read-only `app`, `Notice`, `obsidian`. |
| `renderNullAs`            | `\-`                     | Markdown shown for empty values.                                         |
| `warnOnEmptyResult`       | `true`                   | Show a box for empty tables and task lists.                              |
| `showResultCount`         | `true`                   | Show the row count in the first table header.                            |
| `defaultDateFormat`       | `MMMM dd, yyyy`          | Luxon format for dates.                                                  |
| `defaultDateTimeFormat`   | `h:mm a - MMMM dd, yyyy` | Luxon format for date-times.                                             |
| `maxRecursiveRenderDepth` | `4`                      | How deep nested values are rendered.                                     |

## Development

```bash
npm install
npm run check   # typecheck, lint, format, tests
npm run build   # writes dist/; commit it
```

## License

MIT. The value model, `DataArray`, rendering and metadata parsing are ported from
[obsidian-dataview](https://github.com/blacksmithgu/obsidian-dataview) (MIT, © Michael Brenan);
see `LICENSE`.
