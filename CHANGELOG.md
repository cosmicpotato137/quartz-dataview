# Changelog

## Unreleased

- `moment` (moment.js, as Obsidian bundles it) is available as a global and as
  `obsidian.moment` when `obsidianShims` is on.
- `el.onNodeInserted(listener, once)` calls the listener whenever the element is rendered (added
  to the page, or shown again), as in Obsidian; `el.onWindowMigrated` is accepted and never fires.

## 0.3.0

- Dataview queries (DQL): ` ```dataview ` blocks (`TABLE`, `LIST`, `TASK`, `CALENDAR` with
  `FROM`, `WHERE`, `SORT`, `GROUP BY`, `FLATTEN`, `LIMIT`) and inline `` `= …` `` queries, with a
  port of Dataview's parser, engine and full function library (checked with Dataview's own test
  suite). `dv.query`, `dv.queryMarkdown`, `dv.execute`, `dv.evaluate` and every `dv.func`
  function now work, and Dataview's plugin API is available as `DataviewAPI` and through
  `app.plugins`.
- JS Engine: ` ```js-engine ` / ` ```js-engine-debug ` blocks with `engine.markdown`,
  `engine.query`, `engine.reactive`, `engine.message`, `engine.prompt`, `engine.importJs`,
  `engine.getPlugin` and `engine.internal`.
- Markdown rendered by scripts supports callouts (Quartz's markup) and runs the code blocks and
  inline queries in it, as Obsidian's renderer does.
- `markdownTable` / `markdownList` / `markdownTaskList` produce Dataview's exact output, and task
  lists no longer show a subtask twice when both it and its parent are listed.
- New options: `enableDataview`, `enableInlineDataview`, `inlineQueryPrefix`, `enableDataviewJs`,
  `enableJsEngine`.
- Placeholders are marked with `data-dv-kind`, and the page record is embedded once per page.

## 0.2.0

- Obsidian compatibility for vault scripts (`obsidianShims`): a read-only global `app`
  (`vault`, `vault.adapter` with localStorage-backed writes, `metadataCache`, `workspace`
  navigation, `fileManager.processFrontMatter` as a no-op), `Notice`, and the names Dataview's
  bundle exposes to evaluated code (`DateTime` and the other luxon classes, `Link`, `Values`,
  `DataArray`, `obsidian`).
- Obsidian CSS variables mapped onto Quartz's theme.

## 0.1.0

- First version: runs ` ```dataviewjs ` blocks and inline `$=` queries in the browser, with a
  page index built at build time (frontmatter, inline fields, tags, links, tasks, dates).
