import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent, DayTotal, FocusMode, Task } from "./api";
import type { Block, DayPlan } from "./home-day";
import { MIN_BLOCK_PX, PX_PER_MIN } from "./home-day";
import { type DayView, drawDay, drawDial, type HomeActions, modeSays } from "./home-view";
import { clockName } from "./ledger-free";

const at = (h: number, m = 0, day = 1) => new Date(2026, 11, day, h, m).getTime();
const now = at(10, 40);
const task = (id: string, more: Partial<Task> = {}): Task => ({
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
  estimateMin: 30,
  moved: 0,
  group: "today",
  ...more,
});
const fit = (t: Task, startMs: number, min = t.estimateMin ?? 30): Block => ({ kind: "fit", startMs, endMs: startMs + min * 60_000, task: t });
const meeting = (startMs: number, endMs: number, title: string, joinable?: boolean): CalendarEvent => ({ startMs, endMs, title, ...(joinable === undefined ? {} : { joinable }) });
const meetingBlock = (...meetings: CalendarEvent[]): Block => ({ kind: "meeting", startMs: meetings[0].startMs, endMs: Math.max(...meetings.map((m) => m.endMs)), meetings });

const A = task("A", { title: "Write the essay", group: "overdue", dueDay: "2026-11-30" });
const B = task("B", { title: "Read <b>chapter</b> 3", estimateMin: 60 });
const D = task("D", { title: "Call the bank", estimateMin: null });
const standup = meeting(at(11), at(11, 30), "Standup", true);

function dayPlan(more: Partial<DayPlan> = {}): DayPlan {
  return {
    mode: "day",
    fromMs: at(10),
    toMs: at(18),
    blocks: [fit(A, at(10, 40)), meetingBlock(standup), fit(B, at(11, 30))],
    first: A,
    untimed: [D],
    freeMs: 190 * 60_000,
    plannedMin: 90,
    ...more,
  };
}

const study: FocusMode = { name: "Study", minutes: 50, list: "Social", layout: "Desk", apps: [{ name: "Word", path: "w" }, { name: "Chrome", path: "c" }] };

function view(more: Partial<DayView> = {}): DayView {
  return { plan: dayPlan(), modes: [study], running: false, now, reminder: "", usualMs: null, doneToday: [], ...more };
}

let main: HTMLElement;
let side: HTMLElement;
let act: { [K in keyof HomeActions]: ReturnType<typeof vi.fn> };
const draw = (v: DayView = view()) => drawDay(main, side, v, act as unknown as HomeActions);
const key = (root: ParentNode, k: string) => root.querySelector<HTMLElement>(`[data-key="${k}"]`);
const texts = (root: ParentNode, sel: string) => [...root.querySelectorAll(sel)].map((e) => e.textContent?.trim());

beforeEach(() => {
  document.body.innerHTML = `<button id="outside">Outside</button><main id="m"></main><aside id="s"></aside>`;
  main = document.getElementById("m")!;
  side = document.getElementById("s")!;
  act = { done: vi.fn(), open: vi.fn(), focus: vi.fn(), join: vi.fn(), startMode: vi.fn(), add: vi.fn(), plan: vi.fn(), openLedger: vi.fn(), openChrono: vi.fn(), resume: vi.fn() };
});

// jsdom lays nothing out, so what keeps a block's controls in sight is read from the stylesheet as
// written. Kairo carries no Node types, so the module is named at run time.
const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as { readFileSync(path: string, encoding: "utf8"): string };
const css = fs.readFileSync("src/styles.css", "utf8");
/// Every declaration block in styles.css whose selector list names `cls`.
const rulesFor = (cls: string) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(",").some((s) => s.includes(cls))).map((m) => `${m[1].trim()} {${m[2]}}`);

describe("a block's controls stay in sight", () => {
  it("never wraps or clips a block, only ellipsises its name", () => {
    const block = rulesFor(".home-block").join("\n");
    expect(block).not.toMatch(/overflow:\s*hidden/);
    expect(block).not.toMatch(/flex-wrap:\s*wrap/);
    expect(rulesFor(".home-meeting").join("\n")).not.toMatch(/flex-wrap:\s*wrap/);
    expect(rulesFor(".home-name").join("\n")).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("keeps a name at least 7em wide, the time giving way before it", () => {
    expect(rulesFor(".home-open").join("\n")).toMatch(/\.home-open \{[^}]*min-width:\s*7em/);
    const when = rulesFor(".home-line > .home-when").join("\n");
    expect(when).toMatch(/flex:\s*0 1 auto/);
    expect(when).toMatch(/min-width:\s*0/);
    expect(when).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("puts the side column under the day below 860px, where a block's line would not fit", () => {
    // At 860px: 780px inside the page, 250px side, 40px gap, so 490px of day; blocks 426px, 410px
    // inside: tick 24, name 98 (7em), time "10:40 AM · 1h 30m" about 115, Overdue 48, Focus 39 and
    // four 8px gaps take 356. Narrower, the day takes the page's width.
    expect(css).toMatch(/@media \(max-width: 859px\)\s*\{\s*#tab-home\s*\{\s*display:\s*block;/);
  });

  it("raises a block with the keyboard in it over the ones around it", () => {
    expect(rulesFor(".home-block:focus-within").join("\n")).toMatch(/z-index:\s*[2-9]/);
  });

  it("titles each name with all of it, for when it is cut short", () => {
    draw();
    expect(key(main, "open:A")!.title).toBe("Write the essay");
    expect(side.querySelector<HTMLElement>(".home-start [data-key='open:A']")!.title).toBe("Write the essay");
    expect(main.querySelector<HTMLElement>(".home-meeting .home-name")!.title).toBe("Standup");
  });

  it("keeps every control in a short block at least 24px", () => {
    for (const rule of rulesFor(".home-block.short")) expect(rule, rule).not.toMatch(/(?:height|min-height|width):\s*(?:1\d|2[0-3])px/);
  });

  it("draws a meeting block tall enough for each meeting", () => {
    const quick = [meeting(at(11), at(11, 15), "One", true), meeting(at(11, 5), at(11, 15), "Two", true)];
    draw(view({ plan: dayPlan({ blocks: [meetingBlock(...quick), fit(B, at(11, 15))] }) }));
    const [m, b] = [...main.querySelectorAll<HTMLElement>("ol > li")];
    expect(parseFloat(m.style.height)).toBeGreaterThanOrEqual(2 * MIN_BLOCK_PX);
    expect(parseFloat(b.style.top)).toBeGreaterThanOrEqual(parseFloat(m.style.top) + parseFloat(m.style.height));
  });
});

describe("the timeline", () => {
  it("is a list in time order, with hour marks, the time gone and a now line kept from screen readers", () => {
    draw();
    const list = main.querySelector("ol")!;
    expect(list.getAttribute("aria-label")).toBe("Today, hour by hour");
    const items = [...list.children];
    expect(items.every((li) => li.tagName === "LI")).toBe(true);
    expect(items.map((li) => li.querySelector(".home-name")?.textContent)).toEqual(["Write the essay", "Standup", "Read <b>chapter</b> 3"]);
    // Titles are text, never markup.
    expect(list.querySelector("b")).toBeNull();
    const marks = main.querySelectorAll(".home-hour");
    expect(marks.length).toBeGreaterThanOrEqual(8);
    for (const el of [main.querySelector(".home-hours")!, main.querySelector(".home-gone")!, main.querySelector(".home-now")!]) {
      expect(el.getAttribute("aria-hidden")).toBe("true");
      expect(list.contains(el)).toBe(false);
    }
    expect((main.querySelector(".home-gone") as HTMLElement).style.height).toBe(`${40 * PX_PER_MIN}px`);
    expect((main.querySelector(".home-now") as HTMLElement).style.top).toBe(`${40 * PX_PER_MIN}px`);
  });

  it("gives each task a tick, its name, its time and length, Overdue where it is, and Focus", () => {
    draw();
    const [a, , b] = [...main.querySelectorAll("ol > li")];
    expect(a.querySelector(".home-tick")?.getAttribute("aria-label")).toBe("Mark “Write the essay” done");
    expect(a.querySelector(".home-name")?.closest("button")?.getAttribute("aria-label")).toBe("Open “Write the essay” in Ledger");
    expect(a.textContent).toContain(`${clockName(at(10, 40))} · 30m`);
    expect(a.textContent).toContain("Overdue");
    expect(b.textContent).toContain(`${clockName(at(11, 30))} · 1h`);
    expect(b.textContent).not.toContain("Overdue");
    key(a, "tick:A")!.click();
    key(a, "open:A")!.click();
    key(a, "focus:A")!.click();
    expect(act.done).toHaveBeenCalledWith("A");
    expect(act.open).toHaveBeenCalledWith("A");
    expect(act.focus).toHaveBeenCalledWith("A");
    expect(key(a, "focus:A")!.getAttribute("aria-label")).toBe("Focus on “Write the essay”");
  });

  it("offers Join only where there is a call", () => {
    const review = meeting(at(11, 15), at(12), "Review");
    draw(view({ plan: dayPlan({ blocks: [meetingBlock(standup, review)] }) }));
    const block = main.querySelector("ol > li")!;
    expect(texts(block, ".home-name")).toEqual(["Standup", "Review"]);
    expect(block.textContent).toContain(`${clockName(at(11))} – ${clockName(at(11, 30))}`);
    expect(block.textContent).toContain(`${clockName(at(11, 15))} – ${clockName(at(12))}`);
    const joins = [...block.querySelectorAll("button")].filter((b) => b.textContent === "Join");
    expect(joins.map((b) => b.dataset.key)).toEqual([`join:${at(11)}:Standup`]);
    expect(joins[0].getAttribute("aria-label")).toBe("Join “Standup”");
    joins[0].click();
    expect(act.join).toHaveBeenCalledWith(standup);
  });

  it("hides Focus while a session runs", () => {
    draw(view({ running: true }));
    expect(main.querySelector("[data-key^='focus:']")).toBeNull();
    expect(side.querySelector("[data-key^='focus:']")).toBeNull();
    expect(key(main, "tick:A")).not.toBeNull();
  });

  it("says when a task that isn't due would be done, on a quiet day", () => {
    const soon = task("S", { dueDay: "2026-12-02", group: "upcoming" });
    const later = task("L", { dueDay: "2026-12-04", group: "upcoming" });
    const whenever = task("W", { dueDay: null, group: "none" });
    draw(view({ plan: dayPlan({ mode: "quiet", blocks: [fit(soon, at(11)), fit(later, at(12)), fit(whenever, at(13))], first: soon, untimed: [] }) }));
    const [s, l, w] = [...main.querySelectorAll("ol > li")].map((li) => li.textContent);
    expect(s).toContain("tomorrow");
    expect(l).toContain("Fri 4 Dec");
    expect(w).toContain("no date");
  });

  it("reaches the lowest block, past the day's end", () => {
    const late = task("late", { estimateMin: 120 });
    draw(view({ plan: dayPlan({ blocks: [{ kind: "placed", startMs: at(17), endMs: at(19), task: late }] }) }));
    const day = main.querySelector<HTMLElement>(".home-day")!;
    expect(day.style.height).toBe(`${9 * 60 * PX_PER_MIN}px`);
  });

  it("draws a short block on one line", () => {
    draw(view({ plan: dayPlan({ blocks: [fit(task("Q", { estimateMin: 10 }), at(11))] }) }));
    const li = main.querySelector<HTMLElement>("ol > li")!;
    expect(li.classList.contains("short")).toBe(true);
    expect(li.style.height).toBe(`${MIN_BLOCK_PX}px`);
  });

  it("after the working day, keeps the large dial's place and says what was done", () => {
    const after = view({ plan: dayPlan({ mode: "after", blocks: [], first: null, untimed: [D], freeMs: 0, plannedMin: 0 }), now: at(19), doneToday: [task("x", { title: "Sent the <i>report</i>" })] });
    draw(after);
    const dial = main.firstElementChild as HTMLElement;
    expect(dial.id).toBe("home-after-dial");
    expect(dial.childNodes.length).toBe(0);
    expect(main.querySelector("ol[aria-label]")).toBeNull();
    expect(main.querySelector("h2")?.textContent).toBe("Done today");
    expect(texts(main, ".home-done li")).toEqual(["Sent the <i>report</i>"]);
    // What Home draws into it stays, whatever else is redrawn.
    dial.append(document.createElement("svg"));
    draw({ ...after, doneToday: [] });
    expect(main.firstElementChild).toBe(dial);
    expect(dial.childNodes.length).toBe(1);
    expect(main.querySelector(".home-done")?.textContent).toContain("Nothing yet");
  });
});

describe("beside the day", () => {
  it("shows Start with, No time yet, Modes and Left today, in that order", () => {
    draw();
    expect(texts(side, "h2")).toEqual(["Start with", "No time yet", "Modes", "Left today"]);
    const start = side.querySelector(".home-start")!;
    expect(start.textContent).toContain("Write the essay");
    key(start, "focus:A")!.click();
    expect(act.focus).toHaveBeenCalledWith("A");
  });

  it("says nothing is due on a quiet day, with Add a task, and still offers what fits", () => {
    const soon = task("S", { title: "Tidy", dueDay: "2026-12-02", group: "upcoming" });
    draw(view({ plan: dayPlan({ mode: "quiet", blocks: [fit(soon, at(11))], first: soon, untimed: [] }) }));
    const start = side.querySelector(".home-start")!;
    expect(start.querySelector("h2")?.textContent).toBe("Nothing is due");
    expect(start.textContent).toContain("Tidy");
    expect(key(start, "focus:S")).not.toBeNull();
    const add = [...start.querySelectorAll("button")].find((b) => b.textContent === "Add a task")!;
    add.click();
    expect(act.add).toHaveBeenCalled();
    // Nothing due: no Plan button.
    expect(key(side, "plan")).toBeNull();
  });

  it("lists five tasks with no time yet, then how many more", () => {
    const many = ["1", "2", "3", "4", "5", "6", "7"].map((id) => task(id, { estimateMin: null }));
    draw(view({ plan: dayPlan({ untimed: many }) }));
    const part = side.querySelector(".home-untimed")!;
    expect(part.querySelectorAll("[data-key^='tick:']").length).toBe(5);
    expect(key(part, "open:5")).not.toBeNull();
    expect(key(part, "open:6")).toBeNull();
    expect(key(part, "more")!.textContent).toBe("2 more in Ledger");
    key(part, "more")!.click();
    expect(act.openLedger).toHaveBeenCalled();
    expect(act.plan).not.toHaveBeenCalled();
  });

  it("starts a mode, and leaves Modes out with none", () => {
    draw();
    const mode = side.querySelector(".home-modes")!;
    expect(mode.textContent).toContain("Study");
    expect(mode.textContent).toContain(modeSays(study));
    key(mode, "mode:Study")!.click();
    expect(act.startMode).toHaveBeenCalledWith("Study");
    draw(view({ modes: [] }));
    expect(side.querySelector(".home-modes")).toBeNull();
    expect(texts(side, "h2")).not.toContain("Modes");
  });

  it("says what is left of the day, with the Plan button while anything is due", () => {
    draw(view({ reminder: "Next reminder at 3:00 pm: Pay rent", usualMs: 60 * 60_000 }));
    const left = side.querySelector(".home-left")!;
    expect(left.textContent).toContain("3h 10m free");
    expect(left.textContent).toContain("1h 30m planned today, more than the 1h you usually focus");
    expect(left.textContent).toContain("Next reminder at 3:00 pm: Pay rent");
    key(left, "plan")!.click();
    expect(act.plan).toHaveBeenCalled();
  });

  it("leaves out the free time when none is left", () => {
    draw(view({ plan: dayPlan({ freeMs: 0 }) }));
    const left = side.querySelector(".home-left")!;
    expect(left.textContent).not.toContain("free");
    expect(left.textContent).toContain("1h 30m planned today");
  });

  it("says what was planned after hours too", () => {
    draw(view({ plan: dayPlan({ mode: "after", blocks: [], first: null, untimed: [D], freeMs: 0, plannedMin: 90 }), now: at(19) }));
    expect(side.querySelector(".home-left")!.textContent).toContain("1h 30m planned today");
  });
});

describe("what a mode does", () => {
  it("says what a mode does", () => {
    expect(modeSays(study)).toBe("50 min · blocks Social · opens 2 apps · layout Desk");
    expect(modeSays({ ...study, apps: [study.apps[0]] })).toBe("50 min · blocks Social · opens Word · layout Desk");
    expect(modeSays({ ...study, list: null, layout: null, apps: [] })).toBe("50 min");
    expect(modeSays({ ...study, minutes: 0, list: null, layout: null, apps: [] })).toBe("");
  });
});

describe("redrawing", () => {
  it("leaves the page alone when only the time moved", () => {
    draw();
    const list = main.querySelector("ol")!;
    const first = side.firstElementChild;
    draw(view({ now: at(10, 50) }));
    expect(main.querySelector("ol")).toBe(list);
    expect(side.firstElementChild).toBe(first);
    expect((main.querySelector(".home-now") as HTMLElement).style.top).toBe(`${50 * PX_PER_MIN}px`);
    expect((main.querySelector(".home-gone") as HTMLElement).style.height).toBe(`${50 * PX_PER_MIN}px`);
  });

  it("redraws when the time crosses into a block", () => {
    draw();
    const list = main.querySelector("ol")!;
    draw(view({ now: at(11, 5) }));
    expect(main.querySelector("ol")).not.toBe(list);
    expect(main.querySelectorAll("ol > li")[1].textContent).toContain("On now");
  });

  it("calls the newest actions from a page left alone", () => {
    draw();
    const newer = { ...act, done: vi.fn() };
    drawDay(main, side, view({ now: at(10, 41) }), newer as unknown as HomeActions);
    key(main, "tick:A")!.click();
    expect(newer.done).toHaveBeenCalledWith("A");
    expect(act.done).not.toHaveBeenCalled();
  });

  it("keeps the keyboard on the same control after a redraw", () => {
    draw();
    key(main, "focus:B")!.focus();
    draw(view({ plan: dayPlan({ blocks: [fit(B, at(10, 40)), meetingBlock(standup)] }) }));
    expect(document.activeElement).toBe(key(main, "focus:B"));
    // The same key beside the day stays beside the day.
    side.querySelector<HTMLElement>(".home-start [data-key='focus:A']")!.focus();
    draw(view({ reminder: "Next reminder at 4:00 pm: x" }));
    expect(side.querySelector(".home-start")!.contains(document.activeElement)).toBe(true);
    expect((document.activeElement as HTMLElement).dataset.key).toBe("focus:A");
  });

  it("never lands on a tick or another task when the task has gone", () => {
    draw();
    // B moves off the timeline into No time yet: its name there takes the keyboard.
    key(main, "focus:B")!.focus();
    draw(view({ plan: dayPlan({ blocks: [fit(A, at(10, 40))], untimed: [D, B] }), running: true }));
    expect((document.activeElement as HTMLElement).dataset.key).toBe("open:B");
    // B goes altogether: the page itself, not A's controls.
    key(side, "open:B")!.focus();
    draw(view({ plan: dayPlan({ blocks: [fit(A, at(10, 40))], untimed: [D] }) }));
    expect(document.activeElement).toBe(main);
    expect(main.getAttribute("tabindex")).toBe("-1");
    // A tick that has gone does not hand the keyboard to another tick.
    draw();
    key(main, "tick:B")!.focus();
    draw(view({ plan: dayPlan({ blocks: [fit(A, at(10, 40))], untimed: [D] }) }));
    expect(document.activeElement).toBe(main);
  });

  it("leaves the keyboard alone outside the day", () => {
    draw();
    const outside = document.getElementById("outside")!;
    outside.focus();
    draw(view({ plan: dayPlan({ blocks: [] }) }));
    expect(document.activeElement).toBe(outside);
  });
});

describe("the dial", () => {
  const day: DayTotal = { date: "2026-12-01", activeMs: 92 * 60_000, productiveMs: 59 * 60_000, distractingMs: 13 * 60_000 };
  const dialAct = () => ({ openChrono: act.openChrono, resume: act.resume }) as unknown as Pick<HomeActions, "openChrono" | "resume">;

  it("shows today's shares, the productive one in its middle, and opens Chrono", () => {
    const root = document.createElement("div");
    document.body.append(root);
    drawDial(root, day, true, false, dialAct());
    expect(root.querySelectorAll(".dial-arc").length).toBe(3);
    expect(root.querySelector(".dial-centre")?.textContent).toBe("64%");
    expect(root.textContent).toContain("1h 32m today");
    expect(root.textContent).toContain("64% productive");
    expect(root.textContent).not.toContain("neutral");
    root.querySelector<HTMLElement>("[data-key='dial']")!.click();
    expect(act.openChrono).toHaveBeenCalled();
  });

  it("paused offers Resume", () => {
    const root = document.createElement("div");
    drawDial(root, day, false, false, dialAct());
    expect(root.textContent).toContain("Paused");
    const resume = [...root.querySelectorAll("button")].find((b) => b.textContent === "Resume")!;
    resume.click();
    expect(act.resume).toHaveBeenCalled();
  });

  it("says when nothing is tracked yet", () => {
    const root = document.createElement("div");
    drawDial(root, null, true, false, dialAct());
    expect(root.textContent).toContain("Nothing tracked yet today");
    drawDial(root, { ...day, activeMs: 0, productiveMs: 0, distractingMs: 0 }, true, false, dialAct());
    expect(root.textContent).toContain("Nothing tracked yet today");
    expect(root.querySelectorAll(".dial-arc").length).toBe(0);
  });

  it("the large one adds the three times", () => {
    const root = document.createElement("div");
    drawDial(root, day, true, true, dialAct());
    expect(texts(root, ".home-dial-parts li")).toEqual(["59m productive", "20m neutral", "13m distracting"]);
  });

  it("keeps the keyboard on the dial when it redraws", () => {
    const root = document.createElement("div");
    document.body.append(root);
    drawDial(root, day, true, false, dialAct());
    root.querySelector<HTMLElement>("[data-key='dial']")!.focus();
    drawDial(root, { ...day, activeMs: 93 * 60_000 }, true, false, dialAct());
    expect((document.activeElement as HTMLElement).dataset.key).toBe("dial");
  });
});
