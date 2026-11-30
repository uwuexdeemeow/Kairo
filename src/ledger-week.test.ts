import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectWeek, Task } from "./api";
import { filterSummary, matches } from "./ledger-labels";
import { drawFits, fitLines, fitTasks, weekReader } from "./ledger-week";

const MIN = 60_000;
const HOUR = 60 * MIN;

const task = (title: string, extra: Partial<Task> = {}): Task => ({
  id: title,
  title,
  createdMs: 0,
  doneMs: null,
  position: 0,
  focusedMs: 0,
  dueDay: null,
  priority: 1,
  remindMs: null,
  reminded: "",
  note: null,
  steps: [],
  repeat: null,
  tags: [],
  project: "Kairo",
  remindWhen: null,
  estimateMin: null,
  moved: 0,
  group: "none",
  ...extra,
});

const KAIRO = { tag: null, project: "Kairo" };
const week = (hours: number, targetHours = 10): ProjectWeek => ({ ms: hours * HOUR, targetMin: targetHours * 60 });

describe("what fits in the week's time left", () => {
  it("takes each open task that still fits, in the order given", () => {
    const tasks = [
      task("Ring labels", { estimateMin: 60 }),
      task("Password safe", { estimateMin: 480 }),
      task("Docs", { estimateMin: 120 }),
      task("Tidy", { estimateMin: 90 }),
      task("Typo", { estimateMin: 60 }),
    ];
    const { fits, over } = fitTasks(tasks, 240);
    expect(fits).toEqual([
      { title: "Ring labels", needMin: 60 },
      { title: "Docs", needMin: 120 },
      { title: "Typo", needMin: 60 },
    ]);
    expect(over).toEqual([
      { title: "Password safe", needMin: 480 },
      { title: "Tidy", needMin: 90 },
    ]);
  });

  it("asks only for what a task still needs, and nothing once its time has reached the estimate", () => {
    const tasks = [
      task("Half done", { estimateMin: 120, focusedMs: 60 * MIN }),
      // 30 s into the minute: 30 minutes still, rounded up.
      task("Odd", { estimateMin: 60, focusedMs: 30.5 * MIN }),
      task("Reached", { estimateMin: 60, focusedMs: 60 * MIN }),
      task("Past", { estimateMin: 60, focusedMs: 90 * MIN }),
      task("Unsized"),
      task("Finished", { estimateMin: 60, doneMs: 5 }),
      task("Finished unsized", { doneMs: 5 }),
    ];
    expect(fitTasks(tasks, 90)).toEqual({
      fits: [
        { title: "Half done", needMin: 60 },
        { title: "Odd", needMin: 30 },
      ],
      over: [],
      noEstimate: 1,
    });
  });

  it("says what fits, what doesn't, and how many have no estimate", () => {
    const tasks = [task("Fix ring labels", { estimateMin: 60 }), task("Write docs", { estimateMin: 120 }), task("Password safe design", { estimateMin: 480 }), task("a"), task("b")];
    expect(fitLines(tasks, week(6))).toEqual([
      "Fits in 4h: Fix ring labels ~1h to go, Write docs ~2h to go",
      "Doesn't fit: Password safe design ~8h to go",
      "2 with no estimate",
    ]);
  });

  it("names three and counts the rest", () => {
    const tasks = ["a", "b", "c", "d", "e"].map((t) => task(t, { estimateMin: 15 }));
    expect(fitLines(tasks, week(8))).toEqual(["Fits in 2h: a ~15m to go, b ~15m to go, c ~15m to go, and 2 more"]);
    expect(fitLines(tasks, week(9.9))).toEqual(["Doesn't fit: a ~15m to go, b ~15m to go, c ~15m to go, and 2 more"]);
  });

  it("covers only the tasks the tag and project show", () => {
    const tasks = [task("Tagged", { estimateMin: 60, tags: ["ui"] }), task("Other", { estimateMin: 60 }), task("Elsewhere", { estimateMin: 60, tags: ["ui"], project: "Thesis" })];
    expect(fitLines(tasks.filter((t) => matches(t, { tag: "ui", project: "Kairo" })), week(6))).toEqual(["Fits in 4h: Tagged ~1h to go"]);
  });

  it("says nothing with the target met, no target, or nothing read", () => {
    const tasks = [task("a", { estimateMin: 60 }), task("b")];
    expect(fitLines(tasks, week(10))).toEqual([]);
    expect(fitLines(tasks, week(12))).toEqual([]);
    expect(fitLines(tasks, week(6, 0))).toEqual([]);
    expect(fitLines(tasks, null)).toEqual([]);
  });
});

describe("the line for a project's week", () => {
  const tasks = [task("a", { focusedMs: 90 * MIN }), task("b"), task("c", { doneMs: 5 })];

  it("gives time tracked, the target and what's left, in place of the focus time", () => {
    expect(filterSummary(tasks, KAIRO, week(6))).toBe("Kairo · 2 open · 6h of 10h this week · 4h left");
  });

  it("never says the target is met, or nothing is left, a moment early", () => {
    expect(filterSummary(tasks, KAIRO, { ms: 10 * HOUR - 20_000, targetMin: 600 })).toBe("Kairo · 2 open · 9h 59m of 10h this week · 1m left");
    expect(filterSummary(tasks, KAIRO, week(10))).toBe("Kairo · 2 open · 10h of 10h this week · target met");
    expect(filterSummary(tasks, KAIRO, week(11.5))).toBe("Kairo · 2 open · 11h 30m of 10h this week · target met");
  });

  it("gives only the time tracked without a target", () => {
    expect(filterSummary(tasks, KAIRO, week(6, 0))).toBe("Kairo · 2 open · 6h this week");
    expect(filterSummary(tasks, KAIRO, week(0, 0))).toBe("Kairo · 2 open · 0m this week");
  });

  it("stays as it was with nothing read", () => {
    expect(filterSummary(tasks, KAIRO, null)).toBe("Kairo · 2 open · 1h 30m focused");
  });
});

describe("the lines under it", () => {
  it("are shown a paragraph each, and put away when there are none", () => {
    document.body.innerHTML = `<div id="fits" hidden></div>`;
    const root = document.getElementById("fits")!;
    drawFits(root, ["Fits in 1h: a ~1h to go", "1 with no estimate"]);
    expect(root.hidden).toBe(false);
    expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["Fits in 1h: a ~1h to go", "1 with no estimate"]);
    // The same lines leave what's there be.
    const first = root.firstChild;
    drawFits(root, ["Fits in 1h: a ~1h to go", "1 with no estimate"]);
    expect(root.firstChild).toBe(first);
    drawFits(root, []);
    expect(root.hidden).toBe(true);
    expect(root.childElementCount).toBe(0);
  });

  it("show a title as text, not markup", () => {
    document.body.innerHTML = `<div id="fits"></div>`;
    const root = document.getElementById("fits")!;
    drawFits(root, ["Fits in 1h: <b>x</b> ~1h to go"]);
    expect(root.querySelector("b")).toBeNull();
  });
});

describe("reading the week", () => {
  type Pending = { name: string; resolve: (w: ProjectWeek | null) => void; reject: () => void };
  let pending: Pending[];
  let changed: ReturnType<typeof vi.fn>;
  let reader: ReturnType<typeof weekReader>;
  const settle = () => new Promise((r) => setTimeout(r));

  beforeEach(() => {
    pending = [];
    changed = vi.fn();
    reader = weekReader((name) => new Promise((resolve, reject) => pending.push({ name, resolve, reject })), changed);
  });

  it("holds the project's week once it answers, whatever the case asked in", async () => {
    reader.read("Kairo");
    expect(reader.of("Kairo")).toBeNull();
    pending[0].resolve(week(1));
    await settle();
    expect(reader.of("kairo")).toEqual(week(1));
    expect(reader.of("Thesis")).toBeNull();
    expect(reader.of(null)).toBeNull();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("asks nothing with no project", () => {
    reader.read(null);
    expect(pending).toHaveLength(0);
  });

  it("keeps the last week up while the next is read", async () => {
    reader.read("Kairo");
    pending[0].resolve(week(1));
    await settle();
    reader.read("Kairo");
    expect(reader.of("Kairo")).toEqual(week(1));
  });

  it("never lets a slow earlier read overwrite a newer one", async () => {
    reader.read("Kairo");
    reader.read("Kairo");
    pending[1].resolve(week(2));
    await settle();
    pending[0].resolve(week(1));
    await settle();
    expect(reader.of("Kairo")).toEqual(week(2));
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("drops an earlier project's late answer", async () => {
    reader.read("Kairo");
    reader.read("Thesis");
    pending[1].resolve(week(2));
    await settle();
    pending[0].reject();
    await settle();
    expect(reader.of("Thesis")).toEqual(week(2));
  });

  it("has nothing after a read fails, or with no such project", async () => {
    reader.read("Kairo");
    pending[0].resolve(week(1));
    await settle();
    reader.read("Kairo");
    pending[1].reject();
    await settle();
    expect(reader.of("Kairo")).toBeNull();
    expect(changed).toHaveBeenCalledTimes(2);
    reader.read("Kairo");
    pending[2].resolve(null);
    await settle();
    expect(reader.of("Kairo")).toBeNull();
  });
});
