import type { CalendarEvent, Task } from "./api";
import { plannedMinutes } from "./ledger-cost";
import { ALL_DAY_MS, busySpans, freeGaps, type Hours, placedSpan, type Span, suggest } from "./ledger-free";

// What Home draws on the day: meetings, tasks placed in it, and where the others would fit.
// Nothing here is stored; it is all worked out again from the calendar and the tasks as they stand.

const MIN = 60_000;

export type Block =
  | { kind: "meeting"; startMs: number; endMs: number; meetings: CalendarEvent[] }
  | { kind: "placed" | "fit"; startMs: number; endMs: number; task: Task };
export type DayPlan = {
  /// "day" with something due, "quiet" with nothing due, "after" once the working day and the
  /// last meeting are both over.
  mode: "day" | "quiet" | "after";
  fromMs: number;
  toMs: number;
  /// By start.
  blocks: Block[];
  /// The earliest task block: one under way, else the next to come.
  first: Task | null;
  /// Due or overdue with no block, in the order given.
  untimed: Task[];
  freeMs: number;
  /// The estimates on what is due or overdue, in minutes, as Ledger counts them (`plannedMinutes`).
  plannedMin: number;
};

type TaskBlock = Extract<Block, { task: Task }>;
type MeetingBlock = Extract<Block, { kind: "meeting" }>;

const total = (spans: Span[]): number => spans.reduce((sum, s) => sum + (s.endMs - s.startMs), 0);

/// The meetings inside the timeline, those that overlap sharing a block cut to its edges.
function meetingBlocks(events: CalendarEvent[], fromMs: number, toMs: number): MeetingBlock[] {
  const shown = events.filter((e) => e.endMs - e.startMs < ALL_DAY_MS && e.endMs > fromMs && e.startMs < toMs).sort((a, b) => a.startMs - b.startMs);
  const blocks: MeetingBlock[] = [];
  for (const e of shown) {
    const startMs = Math.max(e.startMs, fromMs);
    const endMs = Math.min(e.endMs, toMs);
    const last = blocks[blocks.length - 1];
    if (last && startMs < last.endMs) {
      last.endMs = Math.max(last.endMs, endMs);
      last.meetings.push(e);
    } else blocks.push({ kind: "meeting", startMs, endMs, meetings: [e] });
  }
  return blocks;
}

/// The day from `now` on: `tasks` in the order they would be done, `events` today's calendar.
export function planHome(tasks: Task[], events: CalendarEvent[], now: number, hours: Hours): DayPlan {
  const d = new Date(now);
  const clock = (h: number, min: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, min).getTime();
  const dayStart = clock(0, hours.fromMin);
  const dayEnd = clock(0, hours.toMin);
  const thisHour = clock(d.getHours(), 0);
  // The timeline is the working day, reaching further for a meeting before or after it, so that
  // one can be joined from here. Tasks are only ever fitted inside the working day.
  const midnight = clock(24, 0);
  const meetings = events.filter((e) => e.endMs - e.startMs < ALL_DAY_MS && e.endMs > thisHour && e.startMs < midnight);
  const earliest = Math.min(dayStart, ...meetings.map((e) => new Date(e.startMs).setMinutes(0, 0, 0)));
  const fromMs = Math.max(thisHour, earliest);
  const toMs = Math.min(midnight, Math.max(dayEnd, ...meetings.map((e) => e.endMs)));
  const open = tasks.filter((t) => t.doneMs === null);
  const due = open.filter((t) => t.group === "today" || t.group === "overdue");

  const plannedMin = plannedMinutes(tasks);
  if (now >= toMs) return { mode: "after", fromMs, toMs, blocks: [], first: null, untimed: due, freeMs: 0, plannedMin };

  const mode = due.length ? "day" : "quiet";
  // Placed: a reminder still to come today (as Ledger has it), or one gone by in the working day
  // whose time is under way, which Home keeps where it is and counts as busy.
  const placed: TaskBlock[] = [];
  const underWay: Span[] = [];
  for (const task of open) {
    const span = placedSpan(task, now, hours) ?? underWaySpan(task, now, dayStart, dayEnd);
    if (!span) continue;
    placed.push({ kind: "placed", ...span, task });
    if (span.startMs <= now) underWay.push(span);
  }
  const taken = new Set(placed.map((b) => b.task.id));
  const gaps = freeGaps([...busySpans(events, tasks, now, hours), ...underWay], now, hours);
  const waiting = (mode === "day" ? due : open).filter((t) => !taken.has(t.id));
  const places = suggest(waiting, gaps);
  const fits: TaskBlock[] = [];
  for (const task of waiting) {
    const startMs = places.get(task.id);
    if (startMs !== undefined && task.estimateMin !== null) fits.push({ kind: "fit", startMs, endMs: startMs + task.estimateMin * MIN, task });
  }
  const taskBlocks = [...placed, ...fits].sort((a, b) => a.startMs - b.startMs);

  return {
    mode,
    fromMs,
    toMs,
    blocks: [...meetingBlocks(events, fromMs, toMs), ...taskBlocks].sort((a, b) => a.startMs - b.startMs),
    // A task under way starts before `now`, so it comes first; any other starts at `now` or later
    // (a fit can start at `now` itself, as gaps begin at `now` rounded up to five minutes).
    first: taskBlocks[0]?.task ?? null,
    untimed: due.filter((t) => !taken.has(t.id) && !places.has(t.id)),
    freeMs: total(gaps),
    plannedMin,
  };
}

/// A task whose reminder in the working day [dayStart, dayEnd) has come and whose estimate isn't
/// over yet: its time, which it keeps.
function underWaySpan(t: Task, now: number, dayStart: number, dayEnd: number): Span | null {
  if (t.doneMs !== null || t.remindMs === null || t.estimateMin === null) return null;
  const endMs = t.remindMs + t.estimateMin * MIN;
  if (t.remindMs > now || now >= endMs || t.remindMs < dayStart || t.remindMs >= dayEnd) return null;
  return { startMs: t.remindMs, endMs };
}

/// A short block is a line of 24px controls inside its border; a meeting block holds a line per meeting.
export const PX_PER_MIN = 1.25,
  MIN_BLOCK_PX = 26;

/// Where each block is drawn, in the order given: by its minutes after `fromMs`, tall enough to
/// read (a meeting block a line per meeting), and pushed down rather than over the one before. A
/// task under way since before `fromMs` is drawn from there.
export function layoutBlocks(blocks: Block[], fromMs: number): { top: number; height: number }[] {
  let bottom = -Infinity;
  return blocks.map((b) => {
    const startMs = Math.max(b.startMs, fromMs);
    const top = Math.max(((startMs - fromMs) / MIN) * PX_PER_MIN, bottom);
    const height = Math.max(((b.endMs - startMs) / MIN) * PX_PER_MIN, MIN_BLOCK_PX * (b.kind === "meeting" ? b.meetings.length : 1));
    bottom = top + height;
    return { top, height };
  });
}
