// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { run, runKind, settle, setup } from "./fixtures";

beforeEach(setup);

const dql = (query: string, path?: string) => runKind("dataview", query, { path });
const inline = (expression: string, path?: string) =>
  runKind("dataview", expression, { path, inline: true });

const cells = (el: HTMLElement) =>
  [...el.querySelectorAll("tbody tr")].map((tr) =>
    [...tr.querySelectorAll("td")].map((td) => td.textContent),
  );
const headers = (el: HTMLElement) =>
  [...el.querySelectorAll("thead th")].map((th) => th.textContent);
const items = (el: HTMLElement) =>
  [...el.querySelectorAll("ul.list-view-ul > li")].map((li) => li.textContent);

describe("```dataview blocks", () => {
  it("renders TABLE queries with sorting, links and the result count", async () => {
    const el = await dql(`TABLE status, rating AS "Score"\nFROM #project\nSORT rating DESC`);
    const table = el.querySelector("table.dataview.table-view-table")!;
    expect(headers(table as HTMLElement)).toEqual(["File3", "status", "Score"]);
    expect(cells(el)).toEqual([
      ["Alpha", "active", "4"],
      ["Beta", "done", "2"],
      ["Locked", "-", "-"],
    ]);
    expect(el.querySelector('tbody a.internal[href="/projects/alpha"]')).not.toBeNull();
    expect(el.dataset.dvState).toBe("done");
  });

  it("renders LIST queries, with and without ID and format", async () => {
    expect(items(await dql(`LIST FROM "Projects" WHERE status = "active"`))).toEqual(["Alpha"]);
    expect(items(await dql(`LIST rating FROM "Projects" SORT file.name`))).toEqual([
      "Alpha: 4",
      "Beta: 2",
    ]);
    expect(
      items(
        await dql(
          `LIST WITHOUT ID file.name + " (" + rating + ")"\nFROM "Projects"\nSORT file.name DESC`,
        ),
      ),
    ).toEqual(["Beta (2)", "Alpha (4)"]);
  });

  it("supports link sources, negation, comments and LIMIT", async () => {
    expect(items(await dql(`LIST FROM [[Beta]] SORT file.name`))).toEqual(["Alpha", "Overview"]);
    expect(items(await dql(`LIST FROM outgoing([[Overview]])`))).toEqual(["Alpha", "Beta"]);
    expect(
      items(await dql(`// projects only\nLIST FROM #project AND -"Secret" // inline\nLIMIT 1`)),
    ).toEqual(["Alpha"]);
  });

  it("groups and flattens", async () => {
    const grouped = await dql(`TABLE length(rows) AS Count FROM #project GROUP BY status`);
    expect(headers(grouped)).toEqual(["status3", "Count"]);
    expect(cells(grouped)).toEqual([
      ["-", "1"],
      ["active", "1"],
      ["done", "1"],
    ]);

    const flat = await dql(
      `TABLE WITHOUT ID T.text AS Task, T.completed AS Done\nFROM "Projects"\nFLATTEN file.tasks AS T`,
    );
    expect(cells(flat)).toEqual([
      ["write docs [due:: 2024-05-02]", "false"],
      ["ship it", "true"],
    ]);
  });

  it("uses `this`, link indexing and functions", async () => {
    const el = await dql(
      `TABLE WITHOUT ID related.status AS Rel, dateformat(started, "yyyy-MM") AS Month,\n` +
        `  upper(this.status) AS Me, choice(rating > 3, "high", "low") AS Level\n` +
        `WHERE file.path = this.file.path`,
    );
    expect(cells(el)).toEqual([["done", "2024-03", "ACTIVE", "high"]]);
  });

  it("renders TASK queries, nested and grouped", async () => {
    const open = await dql(`TASK FROM "Projects" WHERE !completed`);
    const top = open.querySelector(".dataview-container > ul.contains-task-list > li")!;
    expect(top.classList.contains("task-list-item")).toBe(true);
    expect(top.querySelector(":scope > span")!.textContent).toContain("write docs");
    // The completed subtask still shows under its parent.
    expect(top.querySelector("li.is-checked")!.textContent).toBe("ship it");

    const grouped = await dql(`TASK FROM "Projects" GROUP BY file.link`);
    expect(grouped.querySelector("h4 a")!.textContent).toBe("Alpha");
    // The subtask is nested once, not listed again at the top level.
    expect(grouped.querySelectorAll(".result-group > ul > li").length).toBe(1);
  });

  it("reads CSV sources", async () => {
    const el = await dql(`TABLE WITHOUT ID name, count FROM csv("data/table.csv") SORT count DESC`);
    expect(cells(el)).toEqual([
      ["bar", "5"],
      ["foo", "3"],
    ]);
  });

  it("renders a month calendar with a dot per page", async () => {
    const el = await dql(`CALENDAR date(today) FROM "Projects"`);
    const today = el.querySelector("td.dataview-calendar-day.today")!;
    const dots = [...today.querySelectorAll("a.dataview-calendar-dot")];
    expect(dots.map((a) => a.getAttribute("href")).sort()).toEqual([
      "/projects/alpha",
      "/projects/beta",
    ]);
    const month = el.querySelector(".dataview-calendar-month")!.textContent;
    (el.querySelector('button[aria-label="Next month"]') as HTMLButtonElement).click();
    expect(el.querySelector(".dataview-calendar-month")!.textContent).not.toBe(month);
    expect(el.querySelectorAll("a.dataview-calendar-dot").length).toBe(0);
  });

  it("reports parse errors, failing rows and empty results like Dataview", async () => {
    const parse = await dql(`TABLE FROM`);
    expect(parse.querySelector("pre.dataview-error")!.textContent).toMatch(
      /^Dataview: PARSING FAILED at line 1/,
    );
    const rows = await dql(`LIST FROM "Projects" WHERE nope(1)`);
    expect(rows.textContent).toContain("Every row during operation 'where' failed");
    expect(rows.textContent).toContain("Unrecognized function name 'nope'");
    const empty = await dql(`LIST FROM #missing`);
    expect(empty.querySelector(".dataview-error-box")!.textContent).toContain(
      "No results to show for list query",
    );
  });
});

describe("inline `= …` queries", () => {
  it("evaluates expressions against the current page", async () => {
    expect((await inline("this.status")).textContent).toBe("active");
    expect((await inline("this.rating * 2")).textContent).toBe("8");
    expect((await inline("[[Beta]].status")).textContent).toBe("done");
    expect((await inline("this.file.name")).querySelector("a")).toBeNull();
    expect((await inline("this.file.link")).querySelector("a")!.getAttribute("href")).toBe(
      "/projects/alpha",
    );
    expect(
      (await inline("date(2024-01-02).year")).classList.contains("dataview-inline-query"),
    ).toBe(true);
  });

  it("renders a short error for bad expressions", async () => {
    const el = await inline("(");
    expect(el.querySelector("code.dataview-error")!.textContent).toMatch(
      /^Dataview \(for inline query '\('\): PARSING FAILED/,
    );
  });
});

describe("DQL from DataviewJS", () => {
  it("runs dv.query, dv.queryMarkdown, dv.execute and dv.evaluate", async () => {
    const el = await run(`
      const result = await dv.query('LIST FROM "Projects" SORT file.name');
      dv.paragraph(result.successful + " " + result.value.type + " " + result.value.values.length);
      const md = await dv.queryMarkdown('TABLE rating FROM "Projects" SORT file.name');
      dv.container.createEl("pre", { text: md.value });
      dv.paragraph(dv.evaluate("x + 6", { x: 2 }).value + " " + dv.tryEvaluate("this.rating"));
      dv.paragraph((await dv.query("TABLE FROM")).successful);
      await dv.execute('LIST FROM "Projects" WHERE rating > 3');
    `);
    const ps = [...el.querySelectorAll(":scope > p")].map((p) => p.textContent);
    expect(ps).toEqual(["true list 2", "8 4", "false"]);
    expect(el.querySelector("pre")!.textContent).toBe(
      "| File                         | rating |\n" +
        "| ---------------------------- | ------ |\n" +
        "| [[Projects/Alpha.md\\|Alpha]] | 4      |\n" +
        "| [[Projects/Beta.md\\|Beta]]   | 2      |\n",
    );
    expect(items(el)).toEqual(["Alpha"]);
  });

  it("exposes Dataview's full function library as dv.func", async () => {
    const el = await run(`
      dv.paragraph([
        dv.func.dateformat(dv.date("2024-03-05"), "MMM d"),
        dv.func.contains(dv.current().file.tags, "#work"),
        dv.func.sum(dv.pages('"Projects"').rating),
        dv.func.join(dv.func.map(["a", "b"], (_ctx, x) => x + x), "-"),
        dv.func.padleft("7", 3, "0"),
      ].join("|"));
    `);
    expect(el.textContent).toBe("Mar 5|true|6|aa-bb|007");
  });

  it("provides the plugin API as DataviewAPI and app.plugins", async () => {
    const el = await run(`
      dv.paragraph(DataviewAPI.pages('"Projects"').length + " " +
        app.plugins.getPlugin("dataview").api.page("Projects/Beta.md").status + " " +
        app.plugins.plugins.dataview.api.evaluate("1 + 1").value);
    `);
    expect(el.textContent).toBe("2 done 2");
  });

  it("runs code blocks in rendered markdown, as Obsidian's renderer does", async () => {
    const el = await run(
      'dv.paragraph("```dataview\\nLIST FROM \\"Projects\\" SORT file.name\\n```"); dv.span("`= this.status`");',
    );
    await settle();
    const nested = el.querySelector(".block-language-dataview")!;
    expect(nested.getAttribute("data-dv-state")).toBe("done");
    expect(items(nested as HTMLElement)).toEqual(["Alpha", "Beta"]);
    expect(el.querySelector(".dataview-inline-query")!.textContent).toBe("active");
  });

  it("renders callouts in markdown, collapsible ones with a working toggle", async () => {
    const el = await run(`dv.el("div", "> [!tip]- Read *me*\\n> hidden body");`);
    const callout = el.querySelector("blockquote.callout.tip")! as HTMLElement;
    expect(callout.dataset.callout).toBe("tip");
    expect(callout.classList.contains("is-collapsed")).toBe(true);
    expect(callout.querySelector(".callout-title-inner em")!.textContent).toBe("me");
    expect(callout.querySelector(".callout-content")!.textContent!.trim()).toBe("hidden body");
    (callout.querySelector(".callout-title") as HTMLElement).click();
    expect(callout.classList.contains("is-collapsed")).toBe(false);
  });
});
