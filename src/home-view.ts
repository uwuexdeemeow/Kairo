import type { CalendarEvent, DayTotal, FocusMode, Task } from "./api";
import { isoDate } from "./calendar";
import { dayParts } from "./chrono-look";
import { glyph } from "./glyphs";
import { type Block, type DayPlan, layoutBlocks, PX_PER_MIN } from "./home-day";
import { estimateName, loadLine } from "./ledger-cost";
import { clockName } from "./ledger-free";
import { planTitle } from "./ledger-plan";
import { dayText } from "./ledger-tasks";
import { dialSvg } from "./logos";
import { fmtDur, h, pct } from "./ui";

// Home's day drawn: the timeline in `main`, what to start with and what is left beside it, and
// Chrono's dial. Every title and meeting name is set as text. A redraw that would draw the same
// page leaves it alone, and one that doesn't keeps the keyboard where it was.

export type HomeActions = {
  done(id: string): void;
  open(id: string): void;
  focus(id: string): void;
  join(m: CalendarEvent): void;
  startMode(name: string): void;
  add(): void;
  plan(): void;
  openLedger(): void;
  openChrono(): void;
  resume(): void;
};
export type DayView = { plan: DayPlan; modes: FocusMode[]; running: boolean; now: number; reminder: string; usualMs: number | null; doneToday: Task[] };

const MIN = 60_000;
/// A block shorter than this is one line of controls with no room around it.
const SHORT_PX = 44;
/// Tasks listed under No time yet before "N more in Ledger".
const UNTIMED_SHOWN = 5;

/// The actions a drawn root calls: the newest given, so a page left alone still calls them.
type Acts<A> = { act: A };
const actsOf = new WeakMap<HTMLElement, Acts<unknown>>();
function actsFor<A>(root: HTMLElement, act: A): Acts<A> {
  const kept = (actsOf.get(root) as Acts<A> | undefined) ?? { act };
  kept.act = act;
  actsOf.set(root, kept);
  return kept;
}

/// What each root was last drawn with, as markup, to tell whether a redraw would change it.
const drawnAs = new WeakMap<HTMLElement, string>();

function button(attrs: Record<string, string>, onClick: () => void, ...children: (Node | string)[]): HTMLElement {
  const b = h("button", { type: "button", ...attrs }, ...children);
  b.addEventListener("click", onClick);
  return b;
}

const keyed = (root: ParentNode, key: string) => [...root.querySelectorAll<HTMLElement>("[data-key]")].filter((el) => el.dataset.key === key);
/// The task a control belongs to, by its key.
const taskOf = (key: string) => /^(?:tick|open|focus):(.*)$/s.exec(key)?.[1] ?? null;

/// Runs `draw`, then, if the keyboard was on a control in one of `roots` that it replaced, puts it
/// on the control with the same key (in the same root first), else on the same task's name, else
/// on `fallback`. Never on a tick or another task's control; focus elsewhere is left alone.
function keepingFocus(roots: HTMLElement[], fallback: () => HTMLElement | null, draw: () => void): void {
  const had = document.activeElement as HTMLElement | null;
  const root = had ? roots.find((r) => r.contains(had)) : undefined;
  if (!had || !root) return draw();
  const key = had.closest<HTMLElement>("[data-key]")?.dataset.key ?? null;
  const nth = key ? keyed(root, key).indexOf(had) : -1;
  draw();
  if (root.contains(had) && document.activeElement === had) return;
  const order = [root, ...roots.filter((r) => r !== root)];
  let to: HTMLElement | null | undefined = null;
  if (key) {
    const same = keyed(root, key);
    to = same[nth] ?? same[0] ?? order.map((r) => keyed(r, key)[0]).find(Boolean);
    const task = taskOf(key);
    if (!to && task !== null) to = order.map((r) => keyed(r, `open:${task}`)[0]).find(Boolean);
  }
  (to ?? fallback())?.focus({ preventScroll: true });
}

/// Puts `nodes` in `root` unless they draw just what is there. A child of `root` given as `kept`
/// stays where it is, its contents untouched, in place of the empty element with its id in `nodes`.
function swap(root: HTMLElement, nodes: Node[], kept: HTMLElement | null = null): boolean {
  const box = document.createElement("div");
  box.append(...nodes);
  const html = box.innerHTML;
  if (drawnAs.get(root) === html) return false;
  drawnAs.set(root, html);
  const stays = kept && kept.parentElement === root && box.querySelector(`#${kept.id}`) ? kept : null;
  for (const c of [...root.childNodes]) if (c !== stays) c.remove();
  for (const c of [...box.childNodes]) {
    if (stays && c instanceof HTMLElement && c.id === stays.id) continue;
    root.append(c);
  }
  return true;
}

/// "50 min · blocks Social · opens 2 apps · layout Desk": what a mode does, each part only if set.
export function modeSays(m: FocusMode): string {
  return [
    m.minutes > 0 ? `${m.minutes} min` : "",
    m.list ? `blocks ${m.list}` : "",
    m.apps.length === 1 ? `opens ${m.apps[0].name}` : m.apps.length > 1 ? `opens ${m.apps.length} apps` : "",
    m.layout ? `layout ${m.layout}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/// When a task that isn't due would be done: "tomorrow", its day, or "no date".
function dueWord(t: Task, now: number): string {
  if (!t.dueDay) return "no date";
  const d = new Date(now);
  return t.dueDay === isoDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) ? "tomorrow" : dayText(t.dueDay);
}

type Go = (f: (a: HomeActions) => void) => () => void;

/// A task's tick, its name opening it in Ledger, what's said of it, Overdue, and Focus.
function taskControls(t: Task, said: (Node | string)[], v: DayView, go: Go): HTMLElement[] {
  const tick = button({ class: "home-tick", "aria-label": `Mark “${t.title}” done`, title: "Mark done", "data-key": `tick:${t.id}` }, go((a) => a.done(t.id)), glyph("check"));
  const open = button({ class: "home-open", "aria-label": `Open “${t.title}” in Ledger`, title: t.title, "data-key": `open:${t.id}` }, go((a) => a.open(t.id)), h("span", { class: "home-name" }, t.title));
  const parts = [tick, open];
  if (said.length) parts.push(h("span", { class: "home-when" }, ...said));
  if (t.group === "overdue") parts.push(h("span", { class: "home-late" }, "Overdue"));
  if (!v.running) parts.push(button({ class: "link-btn home-focus", "aria-label": `Focus on “${t.title}”`, "data-key": `focus:${t.id}` }, go((a) => a.focus(t.id)), "Focus"));
  return parts;
}

function blockItem(b: Block, place: { top: number; height: number }, v: DayView, go: Go): HTMLElement {
  const li = h("li", { class: `home-block ${b.kind}${place.height < SHORT_PX ? " short" : ""}` });
  li.style.top = `${place.top}px`;
  li.style.height = `${place.height}px`;
  if (v.now >= b.startMs && v.now < b.endMs) li.append(h("span", { class: "sr-only" }, "On now: "));
  if (b.kind === "meeting") {
    for (const m of b.meetings) {
      const join = m.joinable ? [button({ class: "link-btn home-join", "aria-label": `Join “${m.title}”`, "data-key": `join:${m.startMs}:${m.title}` }, go((a) => a.join(m)), "Join")] : [];
      li.append(h("div", { class: "home-meeting" }, h("span", { class: "home-name", title: m.title }, m.title), h("span", { class: "home-when" }, `${clockName(m.startMs)} – ${clockName(m.endMs)}`), ...join));
    }
    return li;
  }
  const said: (Node | string)[] = [];
  if (b.kind === "fit") said.push(h("span", { class: "sr-only" }, "Fits at "));
  said.push(`${clockName(b.startMs)} · ${estimateName(Math.round((b.endMs - b.startMs) / MIN))}`);
  if (b.kind === "fit" && v.plan.mode === "quiet") said.push(` · ${dueWord(b.task, v.now)}`);
  li.append(h("div", { class: "home-line" }, ...taskControls(b.task, said, v, go)));
  return li;
}

/// The timeline: hour marks, the time gone and the now line (all kept from screen readers), and the
/// blocks as a list in time order. The time gone and the now line are placed by `moveNow`.
function timeline(v: DayView, go: Go): HTMLElement {
  const { fromMs, toMs, blocks } = v.plan;
  const places = layoutBlocks(blocks, fromMs);
  const px = (ms: number) => ((ms - fromMs) / MIN) * PX_PER_MIN;
  // Tall enough for the lowest block: a placed task may end after the day does.
  const height = Math.max(px(toMs), ...places.map((p) => p.top + p.height));
  const hours = h("div", { class: "home-hours", "aria-hidden": "true" });
  const first = new Date(fromMs);
  if (first.getMinutes() || first.getSeconds() || first.getMilliseconds()) first.setHours(first.getHours() + 1, 0, 0, 0);
  for (let t = first.getTime(); px(t) <= height; t += 60 * MIN) {
    const mark = h("div", { class: "home-hour" }, h("span", {}, new Date(t).toLocaleTimeString([], { hour: "numeric" })));
    mark.style.top = `${px(t)}px`;
    hours.append(mark);
  }
  const day = h(
    "div",
    { class: "home-day" },
    hours,
    h("div", { class: "home-gone", "aria-hidden": "true" }),
    h("div", { class: "home-now", "aria-hidden": "true" }),
    h("ol", { class: "home-blocks", "aria-label": "Today, hour by hour" }, ...blocks.map((b, i) => blockItem(b, places[i], v, go))),
  );
  day.style.height = `${height}px`;
  return day;
}

/// Moves the time gone and the now line to `now`, the only part of the day that moves on its own.
function moveNow(main: HTMLElement, v: DayView): void {
  const day = main.querySelector<HTMLElement>(".home-day");
  if (!day) return;
  const height = parseFloat(day.style.height) || 0;
  const at = Math.min(Math.max(((v.now - v.plan.fromMs) / MIN) * PX_PER_MIN, 0), height);
  const gone = day.querySelector<HTMLElement>(".home-gone");
  const line = day.querySelector<HTMLElement>(".home-now");
  if (gone) gone.style.height = `${at}px`;
  if (line) {
    line.style.top = `${at}px`;
    line.hidden = v.now < v.plan.fromMs || v.now > v.plan.toMs;
  }
}

const part = (cls: string, heading: string, ...children: (Node | string)[]) => h("section", { class: `home-part ${cls}` }, h("h2", { class: "home-h" }, heading), ...children);

function sideParts(v: DayView, go: Go): HTMLElement[] {
  const { plan } = v;
  const parts: HTMLElement[] = [];
  // Start with: the earliest task on the timeline, and one press to focus on it.
  const firstBlock = plan.first ? plan.blocks.find((b) => b.kind !== "meeting" && b.task.id === plan.first!.id) : undefined;
  const start: HTMLElement[] = [];
  if (plan.first) {
    const t = plan.first;
    start.push(
      h(
        "div",
        { class: "home-start-task" },
        button({ class: "home-open", "aria-label": `Open “${t.title}” in Ledger`, title: t.title, "data-key": `open:${t.id}` }, go((a) => a.open(t.id)), h("span", { class: "home-name" }, t.title)),
        ...(firstBlock ? [h("span", { class: "home-when" }, `${clockName(firstBlock.startMs)} · ${estimateName(Math.round((firstBlock.endMs - firstBlock.startMs) / MIN))}`)] : []),
        ...(v.running ? [] : [button({ class: "btn primary home-go", "aria-label": `Focus on “${t.title}”`, "data-key": `focus:${t.id}` }, go((a) => a.focus(t.id)), "Focus")]),
      ),
    );
  }
  if (plan.mode === "quiet") parts.push(part("home-start", "Nothing is due", ...start, button({ class: "link-btn home-add", "data-key": "add" }, go((a) => a.add()), "Add a task")));
  else if (start.length) parts.push(part("home-start", "Start with", ...start));

  // No time yet: due with no estimate, or too long for any gap.
  if (plan.untimed.length) {
    const shown = plan.untimed.slice(0, UNTIMED_SHOWN);
    const rows = shown.map((t) => h("li", { class: "home-row" }, ...taskControls(t, t.estimateMin !== null ? [estimateName(t.estimateMin)] : [], v, go)));
    const more = plan.untimed.length - shown.length;
    if (more > 0) rows.push(h("li", {}, button({ class: "link-btn home-more", "data-key": "more" }, go((a) => a.openLedger()), `${more} more in Ledger`)));
    parts.push(part("home-untimed", "No time yet", h("ul", { class: "home-list" }, ...rows)));
  }

  if (v.modes.length) {
    const rows = v.modes.map((m) =>
      h(
        "li",
        { class: "home-row home-mode" },
        h("div", { class: "home-mode-text" }, h("span", { class: "home-name" }, m.name), h("span", { class: "home-when" }, modeSays(m))),
        button({ class: "link-btn home-mode-start", "aria-label": `Start “${m.name}”`, "data-key": `mode:${m.name}` }, go((a) => a.startMode(m.name)), "Start"),
      ),
    );
    parts.push(part("home-modes", "Modes", h("ul", { class: "home-list" }, ...rows)));
  }

  // Left today: free time (none said when none is left), planned time as Ledger counts it, the
  // next reminder, and the Plan button while anything is due.
  const freeMin = plan.mode === "after" ? 0 : Math.round(plan.freeMs / MIN);
  const line = [freeMin > 0 ? `${estimateName(freeMin)} free` : "", loadLine(plan.plannedMin, v.usualMs)].filter(Boolean).join(" · ");
  const due = plan.mode === "day" || plan.untimed.length > 0;
  const late = plan.untimed.some((t) => t.group === "overdue") || plan.blocks.some((b) => b.kind !== "meeting" && b.task.group === "overdue");
  const left: HTMLElement[] = [];
  if (line) left.push(h("p", { class: "home-left-line" }, line));
  if (v.reminder) left.push(h("p", { class: "home-left-line muted" }, v.reminder));
  // Something overdue makes planning the thing to do: a button, not a link.
  if (due) left.push(button({ class: late ? "btn home-plan" : "link-btn home-plan", "data-key": "plan" }, go((a) => a.plan()), planTitle(v.now)));
  if (left.length) parts.push(part("home-left", "Left today", ...left));
  return parts;
}

/// After the working day: the large dial's place (drawn by the dashboard) and what was done.
function afterParts(v: DayView): HTMLElement[] {
  const done = v.doneToday.length ? h("ul", { class: "home-list" }, ...v.doneToday.map((t) => h("li", { class: "home-row" }, h("span", { class: "home-name" }, t.title)))) : h("p", { class: "muted" }, "Nothing yet");
  return [h("div", { id: "home-after-dial", class: "home-after-dial" }), part("home-done", "Done today", done)];
}

/// Draws the day into `main` (the timeline, or after hours the large dial's place and what was
/// done) and `side` (Start with, No time yet, Modes, Left today). Only the now line moves when
/// nothing else shown has changed.
export function drawDay(main: HTMLElement, side: HTMLElement, v: DayView, act: HomeActions): void {
  const acts = actsFor(main, act);
  const go: Go = (f) => () => f(acts.act);
  if (main.getAttribute("tabindex") !== "-1") main.setAttribute("tabindex", "-1");
  main.classList.add("home-main");
  const mainNodes = v.plan.mode === "after" ? afterParts(v) : [timeline(v, go)];
  const sideNodes = sideParts(v, go);
  keepingFocus([main, side], () => main, () => {
    swap(main, mainNodes, main.querySelector<HTMLElement>(":scope > #home-after-dial"));
    swap(side, sideNodes);
  });
  if (v.plan.mode !== "after") moveNow(main, v);
}

/// Chrono's dial for today: productive, neutral and distracting shares, the productive share in its
/// middle, the time beside it; pressing it opens Chrono. The large one adds the three times.
export function drawDial(root: HTMLElement, total: DayTotal | null, tracking: boolean, large: boolean, act: Pick<HomeActions, "openChrono" | "resume">): void {
  const acts = actsFor(root, act);
  const active = Math.max(0, total?.activeMs ?? 0);
  const parts = dayParts(total ?? { activeMs: 0, productiveMs: 0, distractingMs: 0 });
  const share = `${pct(parts.productive, active)}%`;
  const open = button({ class: "home-dial-open", "aria-label": "Open Chrono", "data-key": "dial" }, () => acts.act.openChrono());
  open.innerHTML = dialSvg(active ? parts : { productive: 0, neutral: 0, distracting: 0 }, active ? share : "", active ? "productive" : "");
  // The button says where it goes; the words beside it say the numbers.
  const svg = open.querySelector("svg");
  svg?.removeAttribute("role");
  svg?.removeAttribute("aria-label");
  svg?.setAttribute("aria-hidden", "true");
  const text = h("div", { class: "home-dial-text" });
  if (!tracking) text.append(h("p", { class: "home-dial-total" }, "Paused"), button({ class: "link-btn home-resume", "data-key": "resume" }, () => acts.act.resume(), "Resume"));
  else if (!active) text.append(h("p", { class: "muted" }, "Nothing tracked yet today"));
  else text.append(h("p", { class: "home-dial-total" }, `${fmtDur(active)} today`), h("p", { class: "muted" }, `${share} productive`));
  if (large && active)
    text.append(
      h(
        "ul",
        { class: "home-dial-parts" },
        ...(["productive", "neutral", "distracting"] as const).map((k) => h("li", {}, h("span", { class: `home-swatch ${k}`, "aria-hidden": "true" }), `${fmtDur(parts[k])} ${k}`)),
      ),
    );
  root.classList.add("home-dial");
  root.classList.toggle("large", large);
  keepingFocus([root], () => root.querySelector<HTMLElement>("[data-key='dial']"), () => swap(root, [open, text]));
}
