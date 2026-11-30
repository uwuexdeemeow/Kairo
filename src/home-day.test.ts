import { describe, expect, it } from "vitest";
import type { CalendarEvent, Task } from "./api";
import { type Block, layoutBlocks, MIN_BLOCK_PX, planHome, PX_PER_MIN } from "./home-day";
import { USUAL_DAY } from "./ledger-free";

const at = (h: number, m = 0) => new Date(2026, 11, 1, h, m).getTime();
const now = at(10, 40);
const meeting = (startMs: number, endMs: number, title = "m"): CalendarEvent => ({ startMs, endMs, title });
const task = (id: string, estimateMin: number | null, more: Partial<Task> = {}): Task => ({
  id,
  title: id,
  createdMs: 0,
  doneMs: null,
  position: 0,
  focusedMs: 0,
  dueDay: "2026-12-01",
  priority: 1,
  remindMs: null,
  reminded: "",
  note: null,
  steps: [],
  repeat: null,
  tags: [],
  project: null,
  remindWhen: null,
  estimateMin,
  moved: 0,
  group: "today",
  ...more,
});
const undated: Partial<Task> = { dueDay: null, group: "none" };
/// A block as what it is, what it holds and when it starts.
const drawn = (blocks: Block[]) => blocks.map((b) => [b.kind, b.kind === "meeting" ? b.meetings.map((m) => m.title).join("+") : b.task.id, b.startMs]);

describe("what goes on the day", () => {
  it("fits today's tasks around meetings", () => {
    const tasks = [task("A", 30, { group: "overdue", dueDay: "2026-11-30" }), task("B", 120), task("C", 15), task("D", null)];
    const events = [meeting(at(11), at(11, 30), "standup"), meeting(at(14, 30), at(15, 30), "review")];
    const plan = planHome(tasks, events, now, USUAL_DAY);
    expect(plan.mode).toBe("day");
    expect(drawn(plan.blocks)).toEqual([
      ["fit", "C", at(10, 40)],
      ["meeting", "standup", at(11)],
      ["fit", "A", at(11, 30)],
      ["fit", "B", at(12)],
      ["meeting", "review", at(14, 30)],
    ]);
    expect(plan.blocks[3].endMs).toBe(at(14));
    expect(plan.first?.id).toBe("C");
    expect(plan.untimed.map((t) => t.id)).toEqual(["D"]);
    expect(plan.fromMs).toBe(at(10));
    expect(plan.toMs).toBe(at(18));
    // 10:40–11:00, 11:30–14:30 and 15:30–18:00.
    expect(plan.freeMs).toBe((20 + 180 + 150) * 60_000);
    expect(plan.plannedMin).toBe(15 + 30 + 120);
  });

  it("counts planned time as Ledger does: the estimates on what is due, whether or not it fits", () => {
    const tasks = [task("due", 30), task("long", 600), task("later", 45, { group: "upcoming", dueDay: "2026-12-09" }), task("done", 20, { doneMs: at(9) })];
    expect(planHome(tasks, [], now, USUAL_DAY).plannedMin).toBe(630);
    // Nothing due: the tasks fitted in say nothing of what is planned today.
    expect(planHome([task("someday", 30, undated)], [], now, USUAL_DAY).plannedMin).toBe(0);
    // After hours what was planned is still said.
    expect(planHome(tasks, [], at(19), USUAL_DAY).plannedMin).toBe(630);
  });

  it("a placed task under way stays at its time", () => {
    const tasks = [task("P", 60, { remindMs: at(10) }), task("next", 30)];
    const plan = planHome(tasks, [], now, USUAL_DAY);
    expect(drawn(plan.blocks)).toEqual([
      ["placed", "P", at(10)],
      ["fit", "next", at(11)],
    ]);
    expect(plan.blocks[0].endMs).toBe(at(11));
    expect(plan.first?.id).toBe("P");
    // Its time is busy: free from 11:00 only.
    expect(plan.freeMs).toBe(7 * 60 * 60_000);
    // Once its time is over it is no longer placed.
    expect(drawn(planHome(tasks, [], at(11, 10), USUAL_DAY).blocks)).toEqual([
      ["fit", "P", at(11, 10)],
      ["fit", "next", at(12, 10)],
    ]);
    // A reminder before the working day places nothing.
    expect(drawn(planHome([task("early", 120, { remindMs: at(8) })], [], at(9, 20), USUAL_DAY).blocks)).toEqual([["fit", "early", at(9, 20)]]);
    // Begun before this hour: it keeps its time, and is drawn from the top of the timeline.
    const begun = planHome([task("B", 90, { remindMs: at(9, 30) })], [], now, USUAL_DAY);
    expect(drawn(begun.blocks)).toEqual([["placed", "B", at(9, 30)]]);
    expect(layoutBlocks(begun.blocks, begun.fromMs)).toEqual([{ top: 0, height: 60 * PX_PER_MIN }]);
  });

  it("a working day from 09:30 starts the timeline there", () => {
    const half = { fromMin: 9 * 60 + 30, toMin: 18 * 60 };
    const before = planHome([task("A", 30)], [], at(7, 10), half);
    expect(before.fromMs).toBe(at(9, 30));
    expect(drawn(before.blocks)).toEqual([["fit", "A", at(9, 30)]]);
    // In its first hour the timeline still starts at 09:30, not 09:00.
    const early = planHome([task("A", 30)], [], at(9, 40), half);
    expect(early.fromMs).toBe(at(9, 30));
    expect(drawn(early.blocks)).toEqual([["fit", "A", at(9, 40)]]);
  });

  it("with nothing due, a placed task keeps its time", () => {
    const tasks = [task("placed", 30, { ...undated, remindMs: at(15) }), task("someday", 30, undated)];
    const plan = planHome(tasks, [], now, USUAL_DAY);
    expect(plan.mode).toBe("quiet");
    expect(drawn(plan.blocks)).toEqual([
      ["fit", "someday", at(10, 40)],
      ["placed", "placed", at(15)],
    ]);
    expect(plan.first?.id).toBe("someday");
  });

  it("leaves finished tasks, and ones due later, off a day with something due", () => {
    const tasks = [task("done", 30, { doneMs: at(9) }), task("later", 30, { group: "upcoming", dueDay: "2026-12-09" }), task("due", 30)];
    const plan = planHome(tasks, [], now, USUAL_DAY);
    expect(drawn(plan.blocks)).toEqual([["fit", "due", at(10, 40)]]);
    expect(plan.untimed).toEqual([]);
  });

  it("a placed task keeps its reminder time", () => {
    const plan = planHome([task("P", 30, { remindMs: at(16) })], [], now, USUAL_DAY);
    expect(drawn(plan.blocks)).toEqual([["placed", "P", at(16)]]);
    expect(plan.blocks[0].endMs).toBe(at(16, 30));
    expect(plan.first?.id).toBe("P");
    expect(plan.untimed).toEqual([]);
    expect(plan.plannedMin).toBe(30);
  });

  it("a task too long for every gap has no time yet", () => {
    const plan = planHome([task("long", 600), task("short", 30)], [], now, USUAL_DAY);
    expect(drawn(plan.blocks)).toEqual([["fit", "short", at(10, 40)]]);
    expect(plan.untimed.map((t) => t.id)).toEqual(["long"]);
  });

  it("overlapping meetings share a block, touching ones don't", () => {
    const events = [meeting(at(12, 30), at(13), "c"), meeting(at(11), at(12), "a"), meeting(at(11, 30), at(12, 30), "b")];
    const plan = planHome([], events, now, USUAL_DAY);
    expect(drawn(plan.blocks)).toEqual([
      ["meeting", "a+b", at(11)],
      ["meeting", "c", at(12, 30)],
    ]);
    expect(plan.blocks[0].endMs).toBe(at(12, 30));
  });

  it("a meeting begun before the timeline starts there and keeps its times", () => {
    const events = [meeting(at(9, 30), at(10, 30), "begun"), meeting(at(9), at(9, 50), "gone"), meeting(at(0), at(23, 59), "all day")];
    const plan = planHome([], events, now, USUAL_DAY);
    expect(drawn(plan.blocks)).toEqual([["meeting", "begun", at(10)]]);
    const block = plan.blocks[0];
    expect(block.endMs).toBe(at(10, 30));
    expect(block.kind === "meeting" && block.meetings[0].startMs).toBe(at(9, 30));
  });

  it("clips a meeting that runs past midnight, and keeps its real times", () => {
    const plan = planHome([], [meeting(at(23), at(25), "night")], now, USUAL_DAY);
    const block = plan.blocks[0];
    expect(block.endMs).toBe(at(24));
    expect(block.kind === "meeting" && block.meetings[0].endMs).toBe(at(25));
  });

  it("with nothing due, other tasks fill the gaps", () => {
    const tasks = [task("someday", 30, undated), task("vague", null, undated), task("done", 30, { doneMs: at(9) })];
    const plan = planHome(tasks, [], now, USUAL_DAY);
    expect(plan.mode).toBe("quiet");
    expect(drawn(plan.blocks)).toEqual([["fit", "someday", at(10, 40)]]);
    expect(plan.first?.id).toBe("someday");
    expect(plan.untimed).toEqual([]);
  });

  it("before the day starts the timeline begins with it", () => {
    const plan = planHome([task("A", 30)], [], at(7, 10), USUAL_DAY);
    expect(plan.fromMs).toBe(at(9));
    expect(drawn(plan.blocks)).toEqual([["fit", "A", at(9)]]);
  });

  it("after the day there is no timeline", () => {
    const tasks = [task("A", 30), task("other", 30, undated)];
    const plan = planHome(tasks, [meeting(at(17), at(18))], at(18), USUAL_DAY);
    expect(plan.mode).toBe("after");
    expect(plan.blocks).toEqual([]);
    expect(plan.first).toBeNull();
    expect(plan.untimed.map((t) => t.id)).toEqual(["A"]);
    expect(plan.freeMs).toBe(0);
    // What was due today is still planned today.
    expect(plan.plannedMin).toBe(30);
  });
});

describe("where blocks are drawn", () => {
  const block = (startMs: number, endMs: number): Block => ({ kind: "fit", startMs, endMs, task: task("t", 15) });

  it("puts a block by its minutes after the start, as tall as it is long", () => {
    expect(layoutBlocks([block(at(11), at(12))], at(10))).toEqual([{ top: 60 * PX_PER_MIN, height: 60 * PX_PER_MIN }]);
  });

  it("short blocks never cover each other", () => {
    const placed = layoutBlocks([block(at(10), at(10, 15)), block(at(10, 15), at(10, 30)), block(at(10, 30), at(10, 45))], at(10));
    expect(placed.map((p) => p.height)).toEqual([MIN_BLOCK_PX, MIN_BLOCK_PX, MIN_BLOCK_PX]);
    for (let i = 1; i < placed.length; i++) expect(placed[i].top).toBeGreaterThanOrEqual(placed[i - 1].top + placed[i - 1].height);
  });

  it("keeps a short block tall enough for a 24px control and its border", () => {
    expect(MIN_BLOCK_PX).toBe(26);
  });

  it("makes a meeting block tall enough for a row per meeting, pushing the next one down", () => {
    const both: Block = { kind: "meeting", startMs: at(10), endMs: at(10, 15), meetings: [meeting(at(10), at(10, 15), "a"), meeting(at(10, 5), at(10, 15), "b")] };
    const placed = layoutBlocks([both, block(at(10, 15), at(10, 30))], at(10));
    expect(placed[0]).toEqual({ top: 0, height: 2 * MIN_BLOCK_PX });
    expect(placed[1].top).toBe(2 * MIN_BLOCK_PX);
    // A long meeting block is as tall as it is long.
    expect(layoutBlocks([{ ...both, endMs: at(11) }], at(10))[0].height).toBe(60 * PX_PER_MIN);
  });
});

describe("meetings outside the working day", () => {
  const titles = (blocks: Block[]) => blocks.flatMap((b) => (b.kind === "meeting" ? b.meetings.map((m) => m.title) : []));

  it("starts the timeline at an early meeting, and puts no task before the working day", () => {
    const events = [meeting(at(8, 15), at(8, 45), "early")];
    const plan = planHome([task("A", 30)], events, at(7, 10), USUAL_DAY);
    expect(plan.fromMs).toBe(at(8));
    expect(titles(plan.blocks)).toEqual(["early"]);
    expect(drawn(plan.blocks)).toContainEqual(["fit", "A", at(9)]);
  });

  it("keeps the timeline until an evening meeting is over, with no task fitted after the day", () => {
    const events = [meeting(at(20), at(21), "call")];
    const plan = planHome([task("A", 30)], events, at(18, 30), USUAL_DAY);
    expect(plan.mode).toBe("day");
    expect([plan.fromMs, plan.toMs]).toEqual([at(18), at(21)]);
    expect(titles(plan.blocks)).toEqual(["call"]);
    expect(plan.untimed.map((t) => t.id)).toEqual(["A"]);
    expect(plan.freeMs).toBe(0);
  });

  it("reaches an evening meeting from inside the working day", () => {
    const plan = planHome([], [meeting(at(17, 30), at(19), "late")], now, USUAL_DAY);
    expect(plan.toMs).toBe(at(19));
    expect(plan.blocks[0].endMs).toBe(at(19));
  });

  it("is after hours once the last meeting is over", () => {
    const events = [meeting(at(20), at(21), "call")];
    expect(planHome([], events, at(20, 59), USUAL_DAY).mode).toBe("quiet");
    expect(planHome([], events, at(21), USUAL_DAY).mode).toBe("after");
    expect(planHome([], [meeting(at(18, 30), at(19), "gone")], at(19, 30), USUAL_DAY).mode).toBe("after");
  });

  it("stops at midnight, and an all-day event changes nothing", () => {
    const over = planHome([], [meeting(at(23), at(25), "night")], now, USUAL_DAY);
    expect(over.toMs).toBe(at(24));
    const allDay = planHome([], [meeting(at(0), at(24), "holiday")], now, USUAL_DAY);
    expect([allDay.fromMs, allDay.toMs]).toEqual([at(10), at(18)]);
  });

  it("leaves a placed task's time to the working day, not to a late meeting", () => {
    const events = [meeting(at(20), at(21), "call")];
    const plan = planHome([task("P", 60, { remindMs: at(18, 15) })], events, at(18, 30), USUAL_DAY);
    expect(plan.blocks.filter((b) => b.kind !== "meeting")).toEqual([]);
  });
});
