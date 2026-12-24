// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installObsidianShims } from "../src/client/obsidian-dom";
import { render } from "../src/client/runtime";
import { CONFIG, fetchMock, placeholder, run, setup } from "./fixtures";

beforeEach(setup);

describe("onNodeInserted", () => {
  type ObsidianElement = HTMLElement & {
    onNodeInserted(listener: () => void, once?: boolean): () => void;
  };
  // Browsers fire this when the element is rendered; happy-dom runs no CSS animations.
  const animationStart = (target: Element, animationName = "node-inserted") =>
    target.dispatchEvent(new AnimationEvent("animationstart", { animationName, bubbles: true }));

  it("calls the listener each time the element is rendered, until stopped", () => {
    installObsidianShims();
    const el = document.createElement("div") as unknown as ObsidianElement;
    const child = el.appendChild(document.createElement("span"));
    const calls: string[] = [];
    const stopEvery = el.onNodeInserted(() => calls.push("every"));
    el.onNodeInserted(() => calls.push("once"), true);
    expect(el.classList.contains("node-insert-event")).toBe(true);
    // The animation ships in the plugin's stylesheet, which every page includes.
    expect(readFileSync("src/styles/dataview.scss", "utf8")).toMatch(
      /@keyframes node-inserted[\s\S]*\.node-insert-event \{\s*animation-duration: 1ms;\s*animation-name: node-inserted;/,
    );

    document.body.appendChild(el);
    animationStart(el);
    animationStart(el, "fade-in");
    animationStart(child);
    animationStart(el);
    expect(calls).toEqual(["every", "once", "every"]);
    // The `once` listener has stopped; the other one still needs the class.
    expect(el.classList.contains("node-insert-event")).toBe(true);

    stopEvery();
    stopEvery();
    animationStart(el);
    expect(calls).toEqual(["every", "once", "every"]);
    expect(el.classList.contains("node-insert-event")).toBe(false);
  });
});

describe("dataviewjs blocks", () => {
  it("runs a script loaded with eval(await dv.io.load(...))", async () => {
    const el = await run(`eval(await dv.io.load("Scripts/someScript.js"));`);
    const table = el.querySelector("table.dataview.table-view-table")!;
    expect(table).not.toBeNull();
    expect(table.querySelector("th")!.textContent).toBe("Name2");
    const rows = [...table.querySelectorAll("tbody tr")].map((tr) =>
      [...tr.querySelectorAll("td")].map((td) => td.textContent),
    );
    expect(rows).toEqual([
      ["Alpha", "active"],
      ["Beta", "done"],
    ]);
    const link = table.querySelector("tbody a")!;
    expect(link.getAttribute("href")).toBe("/projects/alpha");
    expect(link.className).toBe("internal internal-link alias");
    expect(link.getAttribute("data-slug")).toBe("projects/alpha");
    expect(el.dataset.dvState).toBe("done");
  });

  it("evaluates loaded scripts in strict mode, as Obsidian does", async () => {
    const ok = await run(`eval(await dv.io.load("Scripts/helpers.js"));`);
    expect(ok.querySelector("p")!.textContent).toBe("HI");

    // Functions declared inside the eval'd script stay local to it.
    const err = await run(`eval(await dv.io.load("Scripts/helpers.js")); shout("x");`);
    expect(err.querySelector("pre.dataview-error")!.textContent).toContain("shout is not defined");
  });

  it("renders views with their CSS and input", async () => {
    const el = await run(`await dv.view("Scripts/card", { name: "X" });`);
    expect(el.querySelector("style")!.textContent).toContain(".card");
    expect(el.querySelector("div.card")!.textContent).toBe("Card: X");
  });

  it("exposes the current page with fields, dates and links", async () => {
    const el = await run(`
      const p = dv.current();
      dv.paragraph([p.file.name, p.status, p["due-date"].toISODate(), p.related.path,
        p.file.inlinks.map(l => l.path).join("|"), p.file.etags.array().join(","), p.file.tags.length].join(";"));
    `);
    expect(el.textContent).toBe(
      "Alpha;active;2024-05-01;Projects/Beta.md;Notes/Overview.md;#project,#work/client;3",
    );
  });

  it("queries by tag (with subtags), folder, link and negation", async () => {
    const el = await run(`
      dv.paragraph(dv.pages("#work").file.name.join());
      dv.paragraph(dv.pages("#project").length);
      dv.paragraph(dv.pages("[[Alpha]]").file.name.join());
      dv.paragraph(dv.pages("outgoing([[Overview]])").file.name.join());
      dv.paragraph(dv.pages('#project and -"Secret"').file.name.join());
    `);
    expect([...el.querySelectorAll("p")].map((p) => p.textContent)).toEqual([
      "Alpha",
      "3",
      "Overview",
      "Alpha, Beta",
      "Alpha, Beta",
    ]);
  });

  it("renders task lists grouped by file, nested", async () => {
    const el = await run(`dv.taskList(dv.current().file.tasks);`);
    expect(el.querySelector("h4 a")!.textContent).toBe("Alpha");
    expect(el.querySelector("h4 .small-text")!.textContent).toBe("2");
    const outer = el.querySelector("ul.contains-task-list > li.task-list-item")!;
    expect(outer.classList.contains("is-checked")).toBe(false);
    expect(outer.querySelector("input")!.disabled).toBe(true);
    const inner = outer.querySelector("ul.contains-task-list > li.task-list-item.is-checked")!;
    expect(inner.textContent).toBe("ship it");
    const due = await run(`dv.paragraph(dv.current().file.tasks[0].due.toISODate())`);
    expect(due.textContent).toBe("2024-05-02");
  });

  it("renders markdown in values", async () => {
    const el = await run(
      `dv.paragraph("**bold** [[Beta]] #topic ==hi== ![[photo.png|100]] [ext](https://x.org)")`,
    );
    const p = el.querySelector("p")!;
    expect(p.querySelector("strong")!.textContent).toBe("bold");
    expect(p.querySelector('a.internal[href="/projects/beta"]')!.textContent).toBe("Beta");
    expect(p.querySelector("a.tag-link")!.getAttribute("href")).toBe("/tags/topic");
    expect(p.querySelector("mark")!.textContent).toBe("hi");
    expect(p.querySelector("img")!.getAttribute("src")).toBe("/img/photo.png");
    expect(p.querySelector("img")!.getAttribute("width")).toBe("100");
    expect(p.querySelector("a.external")!.getAttribute("href")).toBe("https://x.org");
  });

  it("renders dates, durations, lists and nulls like Dataview", async () => {
    const el = await run(`
      dv.paragraph(dv.date("2024-03-01"));
      dv.paragraph(dv.duration("1 day 3 hours"));
      dv.list([1, [2, 3]]);
      dv.paragraph(null);
    `);
    const ps = [...el.querySelectorAll(":scope > p")].map((p) => p.textContent);
    expect(ps).toEqual(["March 01, 2024", "1 day, 3 hours", "-"]);
    expect(el.querySelector("ul.list-view-ul ul.dataview-result-list-ul")).not.toBeNull();
  });

  it("loads CSVs with dv.io.csv", async () => {
    const el = await run(
      `const rows = await dv.io.csv("data/table.csv"); dv.paragraph(rows.count.sum());`,
    );
    expect(el.textContent).toBe("8");
  });

  it("supports Obsidian's DOM helpers", async () => {
    const el = await run(`
      const box = dv.container.createDiv({ cls: "box" });
      box.createEl("span", { text: "inner", attr: { "data-x": 1 } });
      dv.paragraph("abc".contains("b") + " " + [1, 2].last());
    `);
    expect(el.querySelector("div.box > span[data-x='1']")!.textContent).toBe("inner");
    expect(el.querySelector("p")!.textContent).toBe("true 2");
  });

  it("shows evaluation errors and empty results clearly", async () => {
    const boom = await run(`throw new Error("boom")`);
    expect(boom.querySelector("pre.dataview.dataview-error")!.textContent).toContain(
      "Evaluation Error: Error: boom",
    );
    const empty = await run(`dv.table(["A"], [])`);
    expect(empty.querySelector(".dataview-error-box")!.textContent).toContain("No results");
  });

  it("uses the embedded record for pages missing from (or restricted in) the index", async () => {
    const hidden = { path: "Hidden/Page.md", slug: "hidden/page", frontmatter: { mood: "shy" } };
    const el = await run(
      `dv.paragraph(dv.current().mood + " " + dv.pages().where(p => p.file.path === "Hidden/Page.md").length)`,
      "Hidden/Page.md",
      hidden,
    );
    expect(el.textContent).toBe("shy 0");

    const locked = {
      path: "Secret/Locked.md",
      slug: "secret/locked",
      frontmatter: { title: "Locked", topic: "private" },
    };
    const el2 = await run(`dv.paragraph(dv.current().topic)`, "Secret/Locked.md", locked);
    expect(el2.textContent).toBe("private");
  });
});

describe("inline queries", () => {
  it("renders the value of the expression", async () => {
    const el = await run(`dv.current().rating * 2`, "Projects/Alpha.md", undefined, true);
    expect(el.textContent).toBe("8");
  });

  it("renders a short error for a failing expression", async () => {
    const el = await run(`nope()`, "Projects/Alpha.md", undefined, true);
    expect(el.querySelector("code.dataview-error")!.textContent).toContain("nope is not defined");
  });
});

describe("Obsidian app shim", () => {
  it("exposes the published vault read-only through app.vault and metadataCache", async () => {
    const el = await run(`
      const file = app.vault.getAbstractFileByPath("Projects/Alpha.md");
      const words = (await app.vault.cachedRead(file)).split(" ").length;
      const fm = app.metadataCache.getFileCache(file).frontmatter;
      const beta = app.metadataCache.getFirstLinkpathDest("Beta", file.path);
      const folder = app.vault.getAbstractFileByPath("Projects");
      dv.paragraph([file.basename, file.extension, file.stat.mtime > 0, words, fm.status,
        beta.path, folder.children.length, app.vault.getMarkdownFiles().length,
        app.vault.getAbstractFileByPath("Nope.md")].join("|"));
    `);
    expect(el.textContent).toBe("Alpha|md|true|5|active|Projects/Beta.md|2|4|");
  });

  it("keeps adapter writes in localStorage, over the published file", async () => {
    localStorage.clear();
    const el = await run(`
      const path = "Scripts/widget.settings.json";
      const before = JSON.parse(await app.vault.adapter.read(path)).color;
      await app.vault.adapter.write(path, JSON.stringify({ color: "red" }));
      const after = JSON.parse(await app.vault.adapter.read(path)).color;
      const missing = await app.vault.adapter.exists("Scripts/none.json");
      dv.paragraph([before, after, missing].join("|"));
    `);
    expect(el.textContent).toBe("blue|red|false");
    expect(localStorage.getItem("quartz-dataview:Scripts/widget.settings.json")).toContain("red");
  });

  it("navigates, discards frontmatter writes and rejects vault writes", async () => {
    const spaNavigate = vi.fn();
    vi.stubGlobal("spaNavigate", spaNavigate);
    const el = await run(`
      const file = app.vault.getAbstractFileByPath("Projects/Beta.md");
      await app.workspace.getLeaf(false).openFile(file);
      let seen;
      await app.fileManager.processFrontMatter(file, fm => { seen = fm.status; fm.status = "x"; });
      const again = app.metadataCache.getFileCache(file).frontmatter.status;
      let error = "";
      try { await app.vault.modify(file, "x"); } catch (e) { error = e.message; }
      dv.paragraph([seen, again, error.includes("read-only")].join("|"));
    `);
    expect(el.textContent).toBe("done|done|true");
    expect(String(spaNavigate.mock.calls[0]![0])).toBe("https://example.com/projects/beta");
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("provides Dataview's eval scope (DateTime, Link, obsidian) and Notice", async () => {
    const el = await run(`
      new Notice("saved");
      const holder = dv.el("div", "");
      await obsidian.MarkdownRenderer.render(app, "**bold** [[Beta]]", holder, dv.currentFilePath);
      dv.paragraph(DateTime.fromISO("2024-01-02").toFormat("yyyy") + " " + Duration.fromObject({ days: 2 }).as("hours")
        + " " + (Link.file("x") instanceof Link) + " " + (typeof obsidian.Platform.isMobile));
    `);
    expect(document.querySelector(".notice-container .notice")!.textContent).toBe("saved");
    expect(el.querySelector("strong")!.textContent).toBe("bold");
    expect(el.querySelector('a[href="/projects/beta"]')).not.toBeNull();
    expect(el.querySelector(":scope > p")!.textContent).toBe("2024 48 true boolean");
  });

  it("provides moment.js as obsidian.moment and as a global, as Obsidian does", async () => {
    const el = await run(`
      const day = obsidian.moment("2026-12-05", "YYYY-MM-DD", true);
      dv.paragraph([obsidian.moment === moment, obsidian.moment([2026, 11, 1]).format("MMMM"),
        day.isValid(), day.add(1, "month").format("YYYY-MM-DD"),
        moment("2026-13-05", "YYYY-MM-DD", true).isValid()].join("|"));
    `);
    expect(el.textContent).toBe("true|December|true|2027-01-05|false");
  });

  it("gives view scripts the global app, as in Obsidian", async () => {
    const el = await run(`await dv.view("Scripts/appview")`);
    expect(el.textContent).toBe("4 notes");
  });

  it("explains dv.app when the shims are off", async () => {
    const el = placeholder("dv.app.vault.getFiles()");
    await render([el], { ...CONFIG, obsidianShims: false });
    expect(el.textContent).toContain("obsidianShims");
  });
});
