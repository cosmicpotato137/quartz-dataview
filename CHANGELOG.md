# Changelog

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
