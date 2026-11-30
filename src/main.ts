import { confirmTwice } from "./confirm";
import { type ModeLayouts, readModeLayouts, refreshModeLayouts, renderModes, setUpModeForm } from "./focus-modes";
import { keepFor } from "./keep-for";
import "./fonts";
import { dayParts, watchSvg } from "./chrono-look";
import { meetingBands, meetingLine } from "./meeting-lane";
import { dialSvg, logo } from "./logos";
import "./styles.css";
import { listen } from "@tauri-apps/api/event";
import { api, type AwayStretch, type CalendarEvent, type PomodoroLengths, type CalendarStatus, type Project, type ProjectTime, type ProjectDetail, type Span, type WeekNote, type Category, type CategoryEntry, type DayGoals, type DaySummary, type FocusAction, type FocusBlock, type FocusRule, type FocusOverview, type PomodoroStatus, type FocusSession, type FocusSlot, type BlockList, type BlockLists, type Period, type DeleteRange, type GoalSettings, type Patterns, type PrivacyMode, type SyncState, type Task, type Usage } from "./api";
import { calendar, isoDate, monthStart, parseDate, shiftDate, shiftMonthKeepDay, todayIso, weekdayIndex } from "./calendar";
import { shownControl, useDropdowns } from "./dropdown";
import { replaceTimeInputs } from "./time-select";
import { jumpTo } from "./jump";
import { setUpWalkthrough } from "./walkthrough";
import { loadQuietHours, setUpQuietForm } from "./quiet-hours";
import { WEEKDAYS, clockOf, daysText } from "./week-text";
import { renderBreak, renderFocusTarget, renderWrapUp } from "./focus-summary";
import { renderTaskPicker, type PickerActions } from "./tasks";
import { $, IS_LINUX, IS_MAC, combinedWithOthers, countOf, esc, flash, foldState, fmtClock, fmtDur, followTheme, h, pct, rove, s, why } from "./ui";

// Times of day as Kairo's dropdowns rather than the system's time fields; first, before anything
// takes hold of the fields it replaces.
replaceTimeInputs();

const CATEGORIES: Category[] = ["productive", "neutral", "distracting"];
const LABELS: Record<Category, string> = { productive: "Productive", neutral: "Neutral", distracting: "Distracting" };
const RAMP_STEPS = 7;
/// Heatmap cells with less tracked time than this are too thin to colour.
const MIN_CELL_MS = 15 * 60_000;
const REFRESH_MS = 30_000;
const STATUS_POLL_MS = 10_000;
const HOUR_MS = 3_600_000;

// ---------- helpers ----------

function fmtHour(hour: number): string {
  const h24 = ((hour % 24) + 24) % 24;
  const n = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${n}${h24 < 12 ? "am" : "pm"}`;
}

/// "14:32" for minutes:seconds under an hour, "1:05:09" above.
function fmtElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const [hh, mm, ss] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
  const pad = (n: number) => String(n).padStart(2, "0");
  return hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${pad(mm)}:${pad(ss)}`;
}

// ---------- icons ----------

/// App icons by executable once asked for: a data URL, or null for apps without one.
const icons = new Map<string, string | null>();
const wantedIcons = new Set<string>();
let iconTimer = 0;

/// An app's icon, or a letter badge for sites and apps without one. Icons not yet loaded are
/// fetched in one batch shortly after, and every badge waiting on them is filled in.
function appIcon(key: string, label: string): HTMLElement {
  const el = h("span", { class: "app-icon", "aria-hidden": "true", "data-icon-key": key, "data-icon-label": label });
  paintIcon(el);
  const exe = key.startsWith("app:") ? key.slice(4) : null;
  if (exe && !icons.has(exe)) {
    wantedIcons.add(exe);
    window.clearTimeout(iconTimer);
    iconTimer = window.setTimeout(fetchIcons, 20);
  }
  return el;
}

function paintIcon(el: HTMLElement) {
  const key = el.dataset.iconKey ?? "";
  const url = key.startsWith("app:") ? icons.get(key.slice(4)) : null;
  el.classList.toggle("letter", !url);
  if (url) el.replaceChildren(h("img", { src: url, alt: "" }));
  else el.textContent = (el.dataset.iconLabel ?? "?").replace(/^www\./, "").charAt(0).toUpperCase();
}

async function fetchIcons() {
  const exes = [...wantedIcons];
  wantedIcons.clear();
  if (!exes.length) return;
  let found: Record<string, string> = {};
  try {
    found = await api.appIcons(exes);
  } catch {
    // Letter badges stay; nothing else depends on icons.
  }
  for (const exe of exes) icons.set(exe, found[exe] ?? null);
  for (const el of document.querySelectorAll<HTMLElement>(".app-icon.letter")) paintIcon(el);
}


// ---------- tooltip ----------

const tooltip = $("#tooltip");

function tip(target: Element, html: () => string) {
  const show = () => {
    tooltip.innerHTML = html();
    tooltip.hidden = false;
  };
  target.addEventListener("pointerenter", show);
  target.addEventListener("pointermove", (e) => {
    const ev = e as PointerEvent;
    const { width, height } = tooltip.getBoundingClientRect();
    const x = Math.min(ev.clientX + 14, window.innerWidth - width - 8);
    const y = ev.clientY + 16 + height > window.innerHeight ? ev.clientY - height - 12 : ev.clientY + 16;
    tooltip.style.transform = `translate(${x}px, ${y}px)`;
  });
  target.addEventListener("pointerleave", () => (tooltip.hidden = true));
  // The keyboard gets the same words, beside the element it is on.
  target.addEventListener("focus", () => {
    if (!target.matches(":focus-visible")) return;
    show();
    const r = target.getBoundingClientRect();
    const { width, height } = tooltip.getBoundingClientRect();
    const x = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    const y = r.bottom + 8 + height > window.innerHeight ? Math.max(8, r.top - height - 8) : r.bottom + 8;
    tooltip.style.transform = `translate(${x}px, ${y}px)`;
  });
  target.addEventListener("blur", () => (tooltip.hidden = true));
}

/// Says in words what a chart mark shows, for a screen reader; a mark that is not a button is an
/// image with that label.
function speak(el: Element, label: string) {
  if (el.tagName.toLowerCase() !== "button") el.setAttribute("role", "img");
  el.setAttribute("aria-label", label);
}

const dotHtml = (c: Category) => `<span class="dot ${c}"></span>`;

function renderLegends() {
  for (const el of document.querySelectorAll<HTMLElement>("[data-legend]")) {
    el.replaceChildren(...CATEGORIES.map((c) => h("span", { class: "legend-item" }, h("span", { class: `dot ${c}` }), LABELS[c])));
  }
}

// ---------- today ----------

function stat(label: string, value: string, extra = "", hint = ""): HTMLElement {
  const dd = h("dd", {}, value);
  if (extra) dd.append(h("span", {}, ` · ${extra}`));
  // The definition is a tooltip for the pointer and read with the figure by a screen reader, which
  // never reaches a tooltip.
  if (hint) dd.append(h("span", { class: "sr-only" }, `. ${hint}`));
  return h("div", {}, h("dt", hint ? { title: hint } : {}, label), dd);
}

/// The day shown on the Today view; null follows the current day, including across midnight.
let selectedDay: string | null = null;
/// Earliest day with any recorded session, or null before anything is tracked.
let firstDay: string | null = null;

const shownDay = () => selectedDay ?? todayIso();

function renderDayNav() {
  const day = shownDay();
  const today = todayIso();
  const isToday = day === today;
  const date = parseDate(day);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  const named = date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) });
  $("#today-date").textContent = named;
  $("#today-heading").textContent = isToday ? `Today, ${named}` : named;
  $<HTMLButtonElement>("#day-prev").disabled = !firstDay || day <= firstDay;
  $<HTMLButtonElement>("#day-next").disabled = isToday;
  $("#day-today").hidden = isToday;
}

function goToDay(iso: string | null) {
  const today = todayIso();
  if (iso && firstDay && iso < firstDay) iso = firstDay;
  selectedDay = !iso || iso >= today ? null : iso;
  load("today");
}

function renderToday(d: DaySummary) {
  const isToday = selectedDay === null;
  renderDayNav();
  $("#today-active").textContent = d.activeMs ? fmtDur(d.activeMs) : "0m";
  // The day as Chrono's dial: its ring shared by what the time went on.
  $("#today-dial").innerHTML = d.activeMs ? dialSvg(dayParts(d), `${pct(d.productiveMs, d.activeMs)}%`, "productive") : "";
  const sub = $("#today-sub");
  sub.replaceChildren(d.activeMs ? "on screen, " : isToday ? "on screen so far" : "on screen", ...(d.activeMs ? [h("strong", {}, `${pct(d.productiveMs, d.activeMs)}% productive`)] : []));

  const perHour = d.activeMs ? Math.round(d.switches / (d.activeMs / HOUR_MS)) : 0;
  const meetings = meetingLine(d.meetingMs);
  // Two figures lead, as the week's do; the rest follow smaller, so the row has something to hold.
  $("#today-stats").replaceChildren(
    stat("Longest focus", fmtDur(d.longestFocusMs)),
    stat("Distracting", fmtDur(d.distractingMs), "", "Time in apps and sites in the Distracting category"),
  );
  $("#today-stats-minor").replaceChildren(
    ...(meetings ? [stat("Meetings", meetings, "", "Time on the calendar as meetings, overlaps counted once; not time attended")] : []),
    stat("Deep-work blocks", String(d.deepBlocks), "", "Stretches of 25 minutes or more of productive time"),
    stat("App switches", String(d.switches), d.activeMs ? `${perHour}/h` : ""),
    stat("Focus sessions", String(shownFocus.length), shownFocus.length ? fmtDur(shownFocus.reduce((ms, b) => ms + focusedMs(b), 0)) : ""),
  );
  renderTimeline(d, isToday);
  if (isToday) renderHeadsUp();
  else $("#heads-up").hidden = true;
  renderUsage($("#today-apps"), d.topApps, isToday ? "No app activity yet today." : "No app activity this day.");
  renderUsage($("#today-sites"), d.topSites, isToday ? "No recognised sites yet today." : "No recognised sites this day.");
}

/// Focus sessions on the day the Today view shows, loaded alongside it.
let shownFocus: FocusBlock[] = [];
/// Its meetings from the connected calendars, which keep them for a good while after.
let shownMeetings: CalendarEvent[] = [];
/// Whether reading them failed, which is not the same as a day with none.
let meetingsFailed = false;

/// The whole hours the day's graph spans: from the hour activity began to the hour it ended (or
/// now), at least three hours wide, so short stretches are wide enough to see and point at. A day
/// with nothing in it spans all of it.
function timelineHours(day0: number, times: number[]): [number, number] {
  if (!times.length) return [0, 24];
  const hourOf = (ms: number) => (ms - day0) / HOUR_MS;
  let from = Math.max(0, Math.floor(hourOf(Math.min(...times))));
  let to = Math.min(24, Math.ceil(hourOf(Math.max(...times))));
  const MIN_HOURS = 3;
  if (to - from < MIN_HOURS) {
    to = Math.min(24, from + MIN_HOURS);
    from = Math.max(0, to - MIN_HOURS);
  }
  return [from, to];
}

/// The hour the timeline's close-up is on, and the day that was, so a refresh doesn't move it.
let zoomedHour: { day: string; hour: number } | null = null;
/// The narrowest stretch in the close-up that gets its name written under it.
const ZOOM_NAME_PX = 56;

function renderTimeline(d: DaySummary, isToday: boolean) {
  const day0 = parseDate(shownDay()).getTime();
  const times = [...d.timeline.flatMap((s) => [s.start, s.end]), ...shownFocus.flatMap((b) => [b.start, b.end]), ...shownMeetings.flatMap((m) => [m.startMs, m.endMs]), ...(isToday ? [Date.now()] : [])];
  const [fromHour, toHour] = timelineHours(day0, d.timeline.length || shownFocus.length || shownMeetings.length ? times : []);
  const t0 = day0 + fromHour * HOUR_MS;
  const span = (toHour - fromHour) * HOUR_MS;
  // Hours as Patterns and its insights say them ("10pm"), so one view has one clock.
  const clock = fmtHour;
  const most = d.topApps.slice(0, 3).map((u) => `${u.label} ${fmtDur(u.ms)}`).join(", ");
  const strip = h("div", { class: "timeline", role: "group", "aria-label": `Activity on ${$("#today-date").textContent} from ${clock(fromHour)} to ${clock(toHour)}.${most ? ` Most time: ${most}.` : ""} Arrow keys move between stretches.` });
  const segs: HTMLElement[] = [];
  for (const seg of d.timeline) {
    const el = h("span", { class: `seg ${seg.category}` });
    speak(el, `${seg.label}, ${LABELS[seg.category]}, ${fmtClock(seg.start)} to ${fmtClock(seg.end)}, ${fmtDur(seg.end - seg.start)}`);
    segs.push(el);
    el.style.left = `${((seg.start - t0) / span) * 100}%`;
    el.style.width = `max(calc(${((seg.end - seg.start) / span) * 100}% - 2px), 3px)`;
    tip(el, () => `<strong>${esc(seg.label)}</strong><div>${dotHtml(seg.category)}${LABELS[seg.category]}</div><div class="muted">${fmtClock(seg.start)}–${fmtClock(seg.end)} · ${fmtDur(seg.end - seg.start)}</div>`);
    strip.append(el);
  }
  rove(segs);
  if (isToday) {
    const now = h("span", { class: "now", "aria-hidden": "true" });
    now.style.left = `${((Date.now() - t0) / span) * 100}%`;
    strip.append(now);
  }

  // One hour of it drawn the whole width underneath, where short stretches can be told apart and
  // named: the hour pointed at or reached with the arrow keys, staying put until another is.
  const zoom = h("div", { class: "zoom", "aria-hidden": "true" });
  const zoomMark = h("span", { class: "zoom-window", "aria-hidden": "true" });
  const showHour = (at: number) => {
    const hour = Math.min(toHour - 1, Math.max(fromHour, Math.floor(at)));
    if (zoom.dataset.hour === String(hour)) return;
    zoom.dataset.hour = String(hour);
    zoomedHour = { day: shownDay(), hour };
    zoomMark.style.left = `${((hour - fromHour) / (toHour - fromHour)) * 100}%`;
    zoomMark.style.width = `${100 / (toHour - fromHour)}%`;
    const z0 = day0 + hour * HOUR_MS;
    const wide = $("#today-timeline").clientWidth || 800;
    const band = h("div", { class: "zoom-band" });
    const names = h("div", { class: "zoom-names" });
    let active = 0;
    for (const seg of d.timeline) {
      const [from, to] = [Math.max(seg.start, z0), Math.min(seg.end, z0 + HOUR_MS)];
      if (to <= from) continue;
      active += to - from;
      const [left, width] = [((from - z0) / HOUR_MS) * 100, ((to - from) / HOUR_MS) * 100];
      const el = h("span", { class: `seg ${seg.category}` });
      el.style.left = `${left}%`;
      el.style.width = `max(calc(${width}% - 2px), 2px)`;
      tip(el, () => `<strong>${esc(seg.label)}</strong><div>${dotHtml(seg.category)}${LABELS[seg.category]}</div><div class="muted">${fmtClock(seg.start)}–${fmtClock(seg.end)} · ${fmtDur(seg.end - seg.start)}</div>`);
      band.append(el);
      // A name under each stretch with room for one.
      if ((width / 100) * wide >= ZOOM_NAME_PX) {
        const name = h("span", {}, seg.label);
        name.style.left = `${left}%`;
        name.style.width = `calc(${width}% - 8px)`;
        names.append(name);
      }
    }
    zoom.replaceChildren(
      h("div", { class: "zoom-head" }, h("span", {}, `${clock(hour)}–${clock(hour + 1)}`), h("span", {}, active ? `${fmtDur(active)} on screen` : "Nothing tracked this hour")),
      band,
      names,
    );
  };
  if (d.timeline.length) {
    strip.prepend(zoomMark);
    strip.addEventListener("pointermove", (e) => {
      const box = strip.getBoundingClientRect();
      showHour(fromHour + ((e.clientX - box.left) / box.width) * (toHour - fromHour));
    });
    d.timeline.forEach((seg, i) => segs[i].addEventListener("focus", () => showHour((seg.start - day0) / HOUR_MS)));
    // It opens on the hour last looked at on this day; else now, or the last hour with anything in.
    const last = d.timeline[d.timeline.length - 1];
    showHour(zoomedHour?.day === shownDay() ? zoomedHour.hour : ((isToday ? Date.now() : last.end - 1) - day0) / HOUR_MS);
  }

  // A mark every hour on a short day, every two or three on a longer one, and half as many in a
  // narrow window, where they'd run into each other.
  const hours = toHour - fromHour;
  const step = (hours <= 8 ? 1 : hours <= 14 ? 2 : 3) * (window.matchMedia("(max-width: 900px)").matches ? 2 : 1);
  const axis = h("div", { class: "axis", "aria-hidden": "true" });
  for (let hour = fromHour; hour <= toHour; hour += step) {
    const mark = h("span", {}, clock(hour));
    mark.style.left = `${((hour - fromHour) / hours) * 100}%`;
    axis.append(mark);
  }
  const parts: Node[] = d.timeline.length ? [strip, axis, zoom] : [strip, axis];
  // Meetings run as a quieter lane under the focus one: the calendar's word for the time, drawn
  // beside what was tracked, so a meeting no longer looks like a gap.
  const { bands, more } = meetingBands(shownMeetings, t0, span, day0, day0 + 24 * HOUR_MS);
  if (bands.length) {
    const lane = h("div", { class: "meeting-lane", role: "group", "aria-label": `${bands.length + more} ${bands.length + more === 1 ? "meeting" : "meetings"} on the calendar` });
    const marks: HTMLElement[] = [];
    for (const b of bands) {
      const el = h("span", { class: "meeting-band" });
      speak(el, `${b.title}, ${fmtClock(b.start)} to ${fmtClock(b.end)}, ${fmtDur(b.end - b.start)}, on the calendar`);
      marks.push(el);
      el.style.left = `${b.left}%`;
      el.style.width = `max(${b.width}%, 3px)`;
      tip(el, () => `<strong>${esc(b.title)}</strong><div class="muted">${fmtClock(b.start)}–${fmtClock(b.end)} · ${fmtDur(b.end - b.start)} · on the calendar</div>`);
      lane.append(el);
    }
    rove(marks);
    // Under the lane it describes, so the count is read with it.
    parts.unshift(...(more ? [lane, h("p", { class: "muted meeting-more" }, `and ${more} more ${more === 1 ? "meeting" : "meetings"}`)] : [lane]));
  }
  if (meetingsFailed) parts.push(h("p", { class: "muted meeting-more", role: "status" }, "The calendar couldn't be read, so meetings aren't shown."));
  // Focus sessions run as a thin lane above the activity they covered.
  if (shownFocus.length) {
    const lane = h("div", { class: "focus-lane", role: "group", "aria-label": `${shownFocus.length} focus ${shownFocus.length === 1 ? "session" : "sessions"}` });
    const blocks: HTMLElement[] = [];
    for (const b of shownFocus) {
      const el = h("span", { class: `focus-block${b.completed ? "" : " cut"}` });
      speak(el, `Focus session, ${fmtClock(b.start)} to ${fmtClock(b.end)}, ${fmtDur(b.end - b.start)}${b.completed ? "" : ", ended early"}`);
      blocks.push(el);
      el.style.left = `${((b.start - t0) / span) * 100}%`;
      el.style.width = `max(${((b.end - b.start) / span) * 100}%, 3px)`;
      tip(el, () => `<strong>Focus session</strong><div class="muted">${fmtClock(b.start)}–${fmtClock(b.end)} · ${fmtDur(b.end - b.start)}${b.completed ? "" : " · ended early"}</div>`);
      lane.append(el);
    }
    rove(blocks);
    parts.unshift(lane);
  }
  if (!d.timeline.length) parts.push(h("p", { class: "empty" }, isToday ? "Nothing tracked yet today. Chrono records in the background while Kairo runs." : "Nothing was tracked this day."));
  $("#today-timeline").replaceChildren(...parts);
}

function renderUsage(root: HTMLElement, items: Usage[], emptyText: string) {
  if (!items.length) {
    root.replaceChildren(h("p", { class: "empty" }, emptyText));
    return;
  }
  const max = items[0].ms;
  root.replaceChildren(
    ...items.map((u) => {
      const line = h("div", { class: `line ${u.category}` });
      line.style.width = `${Math.max((u.ms / max) * 100, 1)}%`;
      const row = h(
        "div",
        { class: "usage" },
        h("div", { class: "usage-top" }, h("span", { class: "usage-label" }, appIcon(u.key, u.label), u.label), h("span", { class: "usage-value" }, fmtDur(u.ms))),
        line,
      );
      tip(row, () => `<strong>${esc(u.label)}</strong><div>${dotHtml(u.category)}${LABELS[u.category]}<b>${fmtDur(u.ms)}</b></div>`);
      return row;
    }),
  );
}

/// The project open in each projects block, by the block's id.
const openProjects = new Map<string, number>();

/// Time per project in `#<id>`, its block hidden when no project had any. Clicking one opens where
/// its time came from over the same `span` holding `date`.
function renderProjectTimes(id: string, times: ProjectTime[], span: Span, date?: string) {
  $(`#${id}-box`).hidden = !times.length;
  const max = times[0]?.ms ?? 1;
  $(`#${id}`).replaceChildren(
    ...times.map((p) => {
      const line = h("div", { class: "line project" });
      line.style.width = `${Math.max((p.ms / max) * 100, 1)}%`;
      const open = openProjects.get(id) === p.id;
      const row = h(
        "button",
        { class: "usage project-toggle", "aria-expanded": String(open), title: open ? "Hide where this time came from" : "Show where this time came from" },
        h("div", { class: "usage-top" }, h("span", { class: "usage-label" }, p.name), h("span", { class: "usage-value" }, fmtDur(p.ms))),
        line,
      );
      row.addEventListener("click", () => {
        if (open) openProjects.delete(id);
        else openProjects.set(id, p.id);
        renderProjectTimes(id, times, span, date);
      });
      const item = h("div", { class: "project-item" }, row);
      if (open) {
        const box = h("div", { class: "project-detail" }, h("p", { class: "muted" }, "Loading…"));
        item.append(box);
        api
          .projectDetail(p.id, date, span)
          .then((d) => paintProjectDetail(box, d, span))
          .catch((err) => box.replaceChildren(h("p", { class: "empty" }, `Couldn't read it. ${why(err)}`)));
      }
      return item;
    }),
  );
}

/// A bar an hour or a day, then the apps and sites and the window titles behind the time.
function paintProjectDetail(box: HTMLElement, d: ProjectDetail, span: Span) {
  const max = Math.max(...d.bars.map((b) => b.ms), 1);
  const label = (b: { startMs: number }, i: number) => {
    const at = new Date(b.startMs);
    if (span === "day") return i % 6 === 0 ? at.toLocaleTimeString([], { hour: "numeric" }) : "";
    if (span === "week") return at.toLocaleDateString([], { weekday: "short" });
    return at.getDate() % 7 === 1 ? String(at.getDate()) : "";
  };
  const name = (b: { startMs: number }) => {
    const at = new Date(b.startMs);
    return span === "day"
      ? `${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}–${new Date(b.startMs + HOUR_MS).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
      : at.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  };
  const bars = h(
    "div",
    { class: "pd-bars", style: `--bars: ${d.bars.length}` },
    ...d.bars.map((b, i) => {
      const fill = h("span", { class: "pd-fill" });
      fill.style.height = `${(b.ms / max) * 100}%`;
      const col = h("div", { class: "pd-bar", "aria-label": `${name(b)}: ${fmtDur(b.ms)}` }, h("span", { class: "pd-track" }, fill), h("span", { class: "pd-label" }, label(b, i)));
      tip(col, () => `<strong>${esc(name(b))}</strong><div class="muted">${b.ms ? fmtDur(b.ms) : "Nothing"}</div>`);
      return col;
    }),
  );
  const sources = h("div");
  renderUsage(sources, d.sources, "Nothing in this stretch.");
  const top = d.titles[0]?.ms ?? 1;
  const titles = d.titles.length
    ? d.titles.map((t) => {
        const fill = h("div", { class: "line project" });
        fill.style.width = `${Math.max((t.ms / top) * 100, 1)}%`;
        return h(
          "div",
          { class: "usage" },
          h("div", { class: "usage-top" }, h("span", { class: "usage-label pd-title", title: t.title }, t.title), h("span", { class: "usage-value" }, fmtDur(t.ms))),
          fill,
        );
      })
    : [h("p", { class: "empty" }, "No window titles: they're hidden by a privacy rule, or the time matched by site.")];
  box.replaceChildren(
    bars,
    h("div", { class: "pd-columns" }, h("section", {}, h("h3", {}, "Apps and sites"), sources), h("section", {}, h("h3", {}, "Window titles"), ...titles)),
  );
}

/// Settings' projects, each editable in place: a change saves once the field is left.
function renderProjects(projects: Project[]) {
  const status = $("#project-status");
  const save = async (run: () => Promise<Project[]>) => {
    try {
      renderProjects(await run());
      status.textContent = "";
    } catch (err) {
      status.textContent = why(err);
    }
  };
  $("#project-list").replaceChildren(
    ...projects.map((p) => {
      const name = h("input", { class: "filter project-name", value: p.name, maxlength: "60", "aria-label": "Project name" }) as HTMLInputElement;
      const words = h("input", { class: "filter project-keywords", value: p.keywords.join(", "), "aria-label": `Keywords for ${p.name}` }) as HTMLInputElement;
      for (const field of [name, words]) field.addEventListener("change", () => save(() => api.saveProject(p.id, name.value, words.value)));
      const target = minutesSelect(PROJECT_TARGET_CHOICES, p.weekTargetMin, `Weekly target for ${p.name}`, "No weekly target");
      target.addEventListener("change", () => save(() => api.setProjectTarget(p.id, Number(target.value))));
      // Its keywords and target go with it and can't be brought back: a second click, as for history.
      const remove = h("button", { class: "link-btn", "aria-label": `Remove ${p.name}` }, "Remove") as HTMLButtonElement;
      confirmTwice(remove, () => "Press again to remove", () => save(() => api.removeProject(p.id)));
      target.classList.add("project-target");
      return h("div", { class: "project-row" }, name, words, target, remove);
    }),
  );
}

$("#project-add").addEventListener("click", async () => {
  const name = $<HTMLInputElement>("#project-name");
  const words = $<HTMLInputElement>("#project-keywords");
  try {
    renderProjects(await api.saveProject(null, name.value, words.value));
    name.value = "";
    words.value = "";
    $("#project-status").textContent = "";
  } catch (err) {
    $("#project-status").textContent = why(err);
  }
});

/// Goal amounts read "0m" rather than "<1m" when nothing has been used yet.
const fmtGoal = (ms: number) => (ms < 30_000 ? "0m" : fmtDur(ms));

function renderGoals(g: DayGoals, isToday: boolean) {
  // The streak runs up to yesterday, so it only reads naturally next to today.
  renderGoalBox("goals", g, isToday && g.streak ? `${g.streak}-day streak` : "");
}

const AWAY_KINDS: [string, string][] = [
  ["meeting", "Meeting"],
  ["call", "Call"],
  ["break", "Break"],
  ["other", "Something else"],
];

/// Long stretches away from the computer, each asking what it was; labelled, it counts as time.
function renderAway(stretches: AwayStretch[]) {
  $("#away").hidden = !stretches.length;
  $("#away-list").replaceChildren(
    ...stretches.map((s) => {
      const say = async (run: () => Promise<void>) => {
        try {
          await run();
          load();
        } catch (err) {
          $("#away-status").textContent = why(err);
        }
      };
      const buttons = AWAY_KINDS.map(([kind, name]) => {
        const b = h("button", { class: "btn" }, name);
        b.addEventListener("click", () => say(() => api.labelAway(s.startMs, s.endMs, kind)));
        return b;
      });
      const skip = h("button", { class: "link-btn" }, "Dismiss");
      skip.addEventListener("click", () => say(() => api.dismissAway(s.startMs)));
      return h(
        "div",
        { class: "away-row" },
        h("span", { class: "away-time" }, `${fmtClock(s.startMs)}–${fmtClock(s.endMs)}`, h("span", { class: "muted" }, ` · ${fmtDur(s.endMs - s.startMs)}`)),
        h("div", { class: "row-buttons" }, ...buttons, skip),
      );
    }),
  );
}

/// The weekly goals on Week; their streak counts the weeks before, so it shows on this week only.
function renderWeekGoals(g: DayGoals) {
  renderGoalBox("week-goals", g, selectedWeek === null && g.streak ? `${g.streak}-week streak` : "");
}

/// A goals block: `#<id>` holding `#<id>-streak` and `#<id>-list`, hidden with no goals set.
function renderGoalBox(id: string, g: DayGoals, streak: string) {
  const box = $(`#${id}`);
  box.hidden = !g.items.length;
  if (!g.items.length) return;
  $(`#${id}-streak`).textContent = streak;
  $(`#${id}-list`).replaceChildren(
    ...g.items.map((p) => {
      // Productive time and focus are targets to reach; the rest are caps not to pass.
      const target = p.kind === "productive" || p.kind === "focus";
      const over = !p.met && !target;
      const tone = target ? "productive" : over ? "distracting" : "neutral";
      const fill = h("div", { class: `line ${tone}` });
      fill.style.width = `${p.targetMs ? Math.min(p.usedMs / p.targetMs, 1) * 100 : 0}%`;
      // The focus target keeps a streak of its own, said with it.
      const own = p.streak ? ` · ${p.streak}-day streak` : "";
      const value = over ? `${fmtGoal(p.usedMs)} · ${fmtDur(p.usedMs - p.targetMs)} over` : `${fmtGoal(p.usedMs)} of ${fmtDur(p.targetMs)}${own}`;
      return h(
        "div",
        { class: `usage goal${over ? " over" : ""}` },
        h(
          "div",
          { class: "usage-top" },
          // Limits are for one app or site and get its icon; the day-wide goals don't.
          h("span", { class: "usage-label" }, ...(p.kind === "limit" ? [appIcon(p.key, p.label)] : []), p.label),
          h("span", { class: "usage-value" }, value),
        ),
        h("div", { class: "track", role: "img", "aria-label": `${p.label}: ${value}` }, fill),
      );
    }),
  );
}

async function renderHeadsUp() {
  const box = $("#heads-up");
  const h = await api.headsUp().catch(() => null);
  box.hidden = !h;
  if (!h) return;
  $("#heads-up-time").textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  $("#heads-up-title").textContent = h.title;
  $("#heads-up-detail").textContent = h.detail;
}

// ---------- week ----------

/// The Monday of the week shown; null follows the current week.
let selectedWeek: string | null = null;
/// Week shows a week or, switched over, a month or a year.
let span: "week" | "month" | "year" = "week";
/// The 1st of the month shown; null follows the current month.
let selectedMonth: string | null = null;
/// The 1 January of the year shown; null follows the current year.
let selectedYear: string | null = null;

const mondayOf = (iso: string) => shiftDate(iso, -weekdayIndex(iso));
const shownWeek = () => selectedWeek ?? mondayOf(todayIso());
const shownMonth = () => selectedMonth ?? monthStart(todayIso());
const yearStart = (iso: string) => `${iso.slice(0, 4)}-01-01`;
const shownYear = () => selectedYear ?? yearStart(todayIso());
const TOTAL_KEYS = { productive: "productiveMs", neutral: "neutralMs", distracting: "distractingMs" } as const;

/// "+12%" against the week, month or year before, or nothing when that had no time to compare with.
function vsBefore(current: number, previous: number): string {
  if (!previous) return "";
  const change = Math.round(((current - previous) / previous) * 100);
  return `${change >= 0 ? "+" : "−"}${Math.abs(change)}%`;
}

function goToWeek(monday: string | null) {
  const current = mondayOf(todayIso());
  if (monday && firstDay && monday < mondayOf(firstDay)) monday = mondayOf(firstDay);
  selectedWeek = !monday || monday >= current ? null : monday;
  load("week");
}

function goToMonth(first: string | null) {
  const current = monthStart(todayIso());
  if (first && firstDay && first < monthStart(firstDay)) first = monthStart(firstDay);
  selectedMonth = !first || first >= current ? null : first;
  load("week");
}

function goToYear(first: string | null) {
  const current = yearStart(todayIso());
  if (first && firstDay && first < yearStart(firstDay)) first = yearStart(firstDay);
  selectedYear = !first || first >= current ? null : first;
  load("week");
}

/// Steps the week shown, or the month or year, `n` back or on.
function stepPeriod(n: number) {
  if (span === "year") goToYear(shiftMonthKeepDay(shownYear(), 12 * n));
  else if (span === "month") goToMonth(shiftMonthKeepDay(shownMonth(), n));
  else goToWeek(shiftDate(shownWeek(), 7 * n));
}

const backToNow = () => ({ week: goToWeek, month: goToMonth, year: goToYear })[span](null);

function setSpan(next: "week" | "month" | "year") {
  span = next;
  for (const b of document.querySelectorAll<HTMLButtonElement>("#span button")) b.setAttribute("aria-pressed", String(b.dataset.span === next));
}

/// Opens a day from the week chart on the Today view.
function openDay(iso: string) {
  selectedDay = iso >= todayIso() ? null : iso;
  $<HTMLButtonElement>('[data-view="today"]').click();
}

function renderPeriod(w: Period) {
  const month = span === "month";
  const year = span === "year";
  const isNow = { week: selectedWeek, month: selectedMonth, year: selectedYear }[span] === null;
  const start = parseDate(w.start);
  const end = parseDate(w.end);
  const otherYear = end.getFullYear() !== new Date().getFullYear();
  const from = start.toLocaleDateString([], start.getMonth() === end.getMonth() ? { day: "numeric" } : { day: "numeric", month: "long" });
  $("#week-range").textContent = `${from} – ${end.toLocaleDateString([], { day: "numeric", month: "long", ...(otherYear ? { year: "numeric" } : {}) })}`;
  $("#week-title").textContent = year
    ? isNow
      ? "This year so far"
      : String(start.getFullYear())
    : month
    ? isNow
      ? "This month so far"
      : start.toLocaleDateString([], { month: "long", ...(otherYear ? { year: "numeric" } : {}) })
    : isNow
      ? "This week so far"
      : `Week of ${start.toLocaleDateString([], { day: "numeric", month: "long" })}`;
  const unit = span;
  const prev = $<HTMLButtonElement>("#week-prev");
  const next = $<HTMLButtonElement>("#week-next");
  prev.disabled = !firstDay || w.start <= (year ? yearStart(firstDay) : month ? monthStart(firstDay) : mondayOf(firstDay));
  next.disabled = isNow;
  prev.setAttribute("aria-label", `Previous ${unit}`);
  prev.title = `Previous ${unit} (←)`;
  next.setAttribute("aria-label", `Next ${unit}`);
  next.title = `Next ${unit} (→)`;
  const back = $("#week-this");
  back.hidden = isNow;
  back.textContent = `This ${unit}`;
  back.title = `Back to this ${unit} (T)`;

  const [t, p] = [w.totals, w.previous];
  $("#week-stats").replaceChildren(
    stat("Productive", fmtGoal(t.productiveMs), vsBefore(t.productiveMs, p.productiveMs)),
    stat("Distracting", fmtGoal(t.distractingMs), vsBefore(t.distractingMs, p.distractingMs)),
    stat("On screen", fmtGoal(t.activeMs), vsBefore(t.activeMs, p.activeMs)),
  );
  $("#week-stats-minor").replaceChildren(
    stat("Goals met", w.goalDays ? `${w.goalDaysMet} of ${w.goalDays} days` : "None yet"),
    ...(w.goalWeeks ? [stat("Weekly goals", `${w.goalWeeksMet} of ${w.goalWeeks} weeks`)] : []),
    year
      ? stat("Best month", bestMonth(w) ? parseDate(bestMonth(w)!).toLocaleDateString([], { month: "long" }) : "—")
      : stat("Best day", w.bestDay ? parseDate(w.bestDay).toLocaleDateString([], month ? { weekday: "long", day: "numeric" } : { weekday: "long" }) : "—"),
    stat("Focus sessions", String(w.focusSessions), w.focusSessions ? fmtDur(w.focusMs) : ""),
  );
  const before = parseDate(year ? shiftMonthKeepDay(w.start, -12) : month ? shiftMonthKeepDay(w.start, -1) : shiftDate(w.start, -7));
  // A stretch under way is compared with as much of the one before, and says so.
  const beforeEnd = parseDate(w.previousEnd ?? shiftDate(w.start, -1));
  const named = (d: Date, month = true) => d.toLocaleDateString([], { day: "numeric", ...(month ? { month: "long" } : {}), ...(month && year ? { year: "numeric" } : {}) });
  const sameMonth = before.getMonth() === beforeEnd.getMonth() && before.getFullYear() === beforeEnd.getFullYear();
  const stretch = before.getTime() === beforeEnd.getTime() ? named(before) : `${named(before, !sameMonth)} – ${named(beforeEnd)}`;
  $("#week-compare").textContent = p.activeMs ? `Changes compare with ${stretch}${w.previousEnd ? ", up to the same time of day" : ""}.` : "";
  $("#week-chart-title").textContent = year ? "Each month" : "Each day";
  if (year) renderYearChart(w);
  else renderWeekChart(w);
  renderWeekApps(w);
  renderProjectTimes("week-projects", w.topProjects, span, w.start);

  $("#week-limits").replaceChildren(
    ...(w.limitsOver.length
      ? w.limitsOver.map((l) =>
          h(
            "div",
            { class: "usage" },
            h(
              "div",
              { class: "usage-top" },
              h("span", { class: "usage-label" }, l.label),
              h("span", { class: "usage-value over" }, `${fmtDur(l.overMs)} over · ${l.daysOver} ${l.daysOver === 1 ? "day" : "days"}`),
            ),
          ),
        )
      : [h("p", { class: "empty" }, "No limits passed. Daily limits are set in Categories.")]),
  );
}

/// The week's notes in their fields, unless one is being typed in.
function renderWeekNotes(n: WeekNote) {
  for (const [id, text] of [["#week-note-well", n.well], ["#week-note-change", n.change]] as const) {
    const field = $<HTMLTextAreaElement>(id);
    if (document.activeElement !== field) field.value = text;
  }
  $("#week-notes-status").textContent = "";
}

/// A month's or year's weeks that have notes, each under its dates.
function renderPeriodNotes(notes: (WeekNote & { monday: string })[]) {
  $("#period-notes-box").hidden = !notes.length;
  $("#period-notes").replaceChildren(
    ...notes.map((n) => {
      const start = parseDate(n.monday);
      const week = h("button", { class: "link-btn" }, `Week of ${start.toLocaleDateString([], { day: "numeric", month: "long" })}`);
      week.addEventListener("click", () => {
        setSpan("week");
        goToWeek(n.monday);
      });
      return h(
        "article",
        { class: "period-note" },
        h("h3", {}, week),
        ...(n.well ? [h("p", {}, h("span", { class: "muted" }, "Went well · "), n.well)] : []),
        ...(n.change ? [h("p", {}, h("span", { class: "muted" }, "To change · "), n.change)] : []),
      );
    }),
  );
}

/// The year's days added up by month, from January.
function months(w: Period) {
  const out: { first: string; totals: Period["totals"]; met: number; tracked: number }[] = [];
  for (const d of w.days) {
    const first = monthStart(d.date);
    let m = out[out.length - 1];
    if (!m || m.first !== first) out.push((m = { first, totals: { activeMs: 0, productiveMs: 0, neutralMs: 0, distractingMs: 0 }, met: 0, tracked: 0 }));
    for (const k of ["activeMs", "productiveMs", "neutralMs", "distractingMs"] as const) m.totals[k] += d.totals[k];
    if (d.goalsMet !== null) {
      m.tracked += 1;
      m.met += Number(d.goalsMet);
    }
  }
  return out;
}

/// The 1st of the month with the most productive time, or null with none.
function bestMonth(w: Period): string | null {
  const best = months(w).reduce<{ first: string; ms: number } | null>((b, m) => (m.totals.productiveMs > (b?.ms ?? 0) ? { first: m.first, ms: m.totals.productiveMs } : b), null);
  return best?.first ?? null;
}

/// A bar a month; clicking one opens that month.
function renderYearChart(w: Period) {
  const list = months(w);
  const max = Math.max(HOUR_MS, ...list.map((m) => m.totals.activeMs));
  const thisMonth = monthStart(todayIso());
  const chart = $("#week-chart");
  chart.classList.remove("month");
  chart.style.setProperty("--days", "12");
  chart.classList.add("year");
  chart.replaceChildren(
    ...list.map((m) => {
      const date = parseDate(m.first);
      const name = date.toLocaleDateString([], { month: "long", year: "numeric" });
      const bar = h("div", { class: "wk-bar" });
      for (const c of ["distracting", "neutral", "productive"] as const) {
        const ms = m.totals[TOTAL_KEYS[c]];
        if (!ms) continue;
        const part = h("span", { class: `wk-part ${c}` });
        part.style.height = `${(ms / max) * 100}%`;
        bar.append(part);
      }
      const goals = m.tracked ? `${m.met}/${m.tracked}` : "";
      const col = h(
        "button",
        { class: `wk-day${m.first === thisMonth ? " today" : ""}`, "aria-label": `${name}: ${fmtGoal(m.totals.activeMs)} on screen. ${CATEGORIES.map((c) => `${LABELS[c]} ${fmtGoal(m.totals[TOTAL_KEYS[c]])}`).join(", ")}.${m.tracked ? ` Goals met on ${m.met} of ${m.tracked} days.` : ""}` },
        h("span", { class: "wk-value" }, m.totals.activeMs ? fmtHours(m.totals.activeMs) : ""),
        bar,
        h("span", { class: "wk-label" }, date.toLocaleDateString([], { month: "short" })),
        h("span", { class: "wk-goal", title: goals ? `Goals met on ${m.met} of ${m.tracked} days` : "" }, goals),
      ) as HTMLButtonElement;
      col.disabled = m.first > thisMonth;
      tip(col, () => `<strong>${esc(name)}</strong>${CATEGORIES.map((c) => `<div>${dotHtml(c)}${LABELS[c]}<b>${fmtGoal(m.totals[TOTAL_KEYS[c]])}</b></div>`).join("")}`);
      col.addEventListener("click", () => {
        setSpan("month");
        goToMonth(m.first);
      });
      return col;
    }),
  );
  rove([...chart.children]);
}

/// Whole hours for a month's bar, which has no room for minutes: "142h".
const fmtHours = (ms: number) => `${Math.round(ms / HOUR_MS)}h`;

/// A bar per day; a month's are narrow, so they leave out the hours above and, on a small
/// window, most of the dates below.
function renderWeekChart(w: Period) {
  const max = Math.max(HOUR_MS, ...w.days.map((d) => d.totals.activeMs));
  const today = todayIso();
  const month = w.days.length > 7;
  const chart = $("#week-chart");
  chart.classList.remove("year");
  chart.classList.toggle("month", month);
  chart.style.setProperty("--days", String(w.days.length));
  chart.replaceChildren(
    ...w.days.map((d) => {
      const date = parseDate(d.date);
      const name = date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
      // Productive sits at the bottom of each bar, distracting on top.
      const bar = h("div", { class: "wk-bar" });
      for (const c of ["distracting", "neutral", "productive"] as const) {
        const ms = d.totals[TOTAL_KEYS[c]];
        if (!ms) continue;
        const part = h("span", { class: `wk-part ${c}` });
        part.style.height = `${(ms / max) * 100}%`;
        bar.append(part);
      }
      const goal = d.goalsMet === null ? "" : d.goalsMet ? "✓" : "×";
      const col = h(
        "button",
        { class: `wk-day${d.date === today ? " today" : ""}`, "aria-label": `${name}: ${fmtGoal(d.totals.activeMs)} on screen. ${CATEGORIES.map((c) => `${LABELS[c]} ${fmtGoal(d.totals[TOTAL_KEYS[c]])}`).join(", ")}.${d.goalsMet === null ? "" : d.goalsMet ? " Goals met." : " Goals missed."}` },
        h("span", { class: "wk-value" }, d.totals.activeMs && !month ? fmtDur(d.totals.activeMs) : ""),
        bar,
        month
          ? h("span", { class: `wk-label${date.getDate() % 7 === 1 ? "" : " minor"}` }, String(date.getDate()))
          : h("span", { class: "wk-label" }, date.toLocaleDateString([], { weekday: "short" })),
        h("span", { class: `wk-goal${d.goalsMet === false ? " missed" : ""}`, title: d.goalsMet === null ? "" : d.goalsMet ? "Goals met" : "Goals missed" }, goal),
      ) as HTMLButtonElement;
      col.disabled = d.date > today;
      tip(col, () => `<strong>${esc(name)}</strong>${CATEGORIES.map((c) => `<div>${dotHtml(c)}${LABELS[c]}<b>${fmtGoal(d.totals[TOTAL_KEYS[c]])}</b></div>`).join("")}`);
      col.addEventListener("click", () => openDay(d.date));
      return col;
    }),
  );
  rove([...chart.children]);
}

function renderWeekApps(w: Period) {
  const root = $("#week-apps");
  const unit = w.days.length > 31 ? "year" : w.days.length > 7 ? "month" : "week";
  if (!w.topApps.length) {
    root.replaceChildren(h("p", { class: "empty" }, `Nothing tracked this ${unit}.`));
    return;
  }
  const top = w.topApps[0].ms;
  root.replaceChildren(
    ...w.topApps.map((a) => {
      const line = h("div", { class: `line ${a.category}` });
      line.style.width = `${Math.max((a.ms / top) * 100, 1)}%`;
      const diff = a.ms - a.previousMs;
      const delta = !a.previousMs ? "new" : `${diff >= 0 ? "+" : "−"}${fmtGoal(Math.abs(diff))}`;
      return h(
        "div",
        { class: "usage" },
        h(
          "div",
          { class: "usage-top" },
          h("span", { class: "usage-label" }, appIcon(a.key, a.label), a.label),
          h("span", { class: "usage-delta", title: w.previousEnd ? `Change from the same point last ${unit}` : `Change from last ${unit}` }, delta),
          h("span", { class: "usage-value" }, fmtDur(a.ms)),
        ),
        line,
      );
    }),
  );
}

// ---------- patterns ----------

let rangeDays = 30;
let lastPatterns: Patterns | null = null;

function renderPatterns(p: Patterns) {
  lastPatterns = p;
  $("#patterns-days").textContent = `Last ${rangeDays} days · ${p.daysWithData} active`;
  // Nothing recorded in the range: one line says so, rather than "0m", "0%" and empty charts that
  // look broken. (A few days make the page's own "Still learning" card, and its charts begin.)
  if (p.daysWithData === 0) {
    $("#patterns-stats").replaceChildren();
    renderUsage($("#patterns-apps"), [], "No app activity in this range.");
    renderUsage($("#patterns-sites"), [], "No recognised sites in this range.");
    $("#insights").replaceChildren(h("p", { class: "empty" }, `Nothing was tracked in the last ${rangeDays} days. Patterns appear after about three days of tracking.`));
    $("#hourly").replaceChildren();
    $("#heatmap").replaceChildren();
    return;
  }
  const s = p.summary;
  $("#patterns-stats").replaceChildren(
    stat("On screen, per day", fmtGoal(s.avgActiveMs)),
    stat("Productive", `${pct(s.avgProductiveMs, s.avgActiveMs)}%`, fmtGoal(s.avgProductiveMs)),
    stat("Distracting, per day", fmtGoal(s.avgDistractingMs)),
    stat("Focus sessions", String(s.focusSessions), s.focusSessions ? `${fmtGoal(s.avgFocusMs)}/day` : ""),
  );
  renderUsage($("#patterns-apps"), p.topApps, "No app activity in this range.");
  renderUsage($("#patterns-sites"), p.topSites, "No recognised sites in this range.");
  $("#insights").replaceChildren(
    ...p.insights.map((i) =>
      h(
        "article",
        { class: `insight ${i.kind}` },
        h("div", {}, h("div", { class: "insight-metric" }, i.metric), h("div", { class: "insight-unit" }, i.unit)),
        h("div", {}, h("h2", {}, i.title), h("p", {}, i.detail)),
      ),
    ),
  );
  renderHourly(p);
  renderHeatmap(p);
}

function renderHourly(p: Patterns) {
  const root = $("#hourly");
  const days = Math.max(p.daysWithData, 1);
  const width = root.clientWidth || 900;
  const height = 210;
  const m = { top: 4, bottom: 22 };
  const innerH = height - m.top - m.bottom;

  const perDay = p.hourly.map((hr) => ({
    hour: hr.hour,
    productive: hr.productiveMs / days / 60_000,
    neutral: hr.neutralMs / days / 60_000,
    distracting: hr.distractingMs / days / 60_000,
    active: hr.activeMs / days / 60_000,
    switchRate: hr.activeMs ? hr.switches / (hr.activeMs / HOUR_MS) : 0,
  }));
  // The top line is a round number of minutes just above the busiest hour.
  const top = Math.max(10, Math.ceil(Math.max(...perDay.map((d) => d.active)) / 10) * 10);
  const band = width / 24;
  const barW = Math.max(band - 8, 3);
  const base = m.top + innerH;

  const svg = s("svg", { width, height, viewBox: `0 0 ${width} ${height}`, role: "group", "aria-label": "Average minutes per hour of day, split by category. Arrow keys move between hours." });
  const hits: SVGElement[] = [];
  svg.append(s("line", { x1: 0, x2: width, y1: m.top, y2: m.top, class: "top-line" }));
  const topLabel = s("text", { x: width, y: m.top - 6, "text-anchor": "end", class: "axis-text" });
  topLabel.textContent = `${top}m`;
  svg.append(topLabel, s("line", { x1: 0, x2: width, y1: base, y2: base, class: "base-line" }));

  for (const d of perDay) {
    const x = d.hour * band + (band - barW) / 2;
    let y = base;
    const stack = CATEGORIES.map((c) => ({ c, v: d[c] })).filter((seg) => seg.v > 0);
    stack.forEach(({ c, v }, i) => {
      const hgt = (v / top) * innerH;
      const isTop = i === stack.length - 1;
      // 2px background gap between stacked segments.
      const drawH = Math.max(hgt - (isTop ? 0 : 2), 0.5);
      svg.append(isTop ? s("path", { d: roundedTop(x, y - hgt, barW, drawH, 2), class: `fill-${c}` }) : s("rect", { x, y: y - hgt + 2, width: barW, height: drawH, class: `fill-${c}` }));
      y -= hgt;
    });
    if (d.hour % 6 === 0) {
      const t = s("text", { x: d.hour * band + band / 2, y: height - 4, "text-anchor": "middle", class: "axis-text" });
      // As the timeline and the insights say hours ("6am"), so one page has one clock.
      t.textContent = fmtHour(d.hour);
      svg.append(t);
    }
    // Hit target covers the whole column so thin bars are easy to hover.
    const hit = s("rect", { x: d.hour * band, y: m.top, width: band, height: innerH, class: "hit" });
    speak(hit, d.active < 0.5 ? `${fmtHour(d.hour)} to ${fmtHour(d.hour + 1)}: no activity` : `${fmtHour(d.hour)} to ${fmtHour(d.hour + 1)}: ${fmtDur(d.active * 60_000)} on an average day. ${CATEGORIES.map((c) => `${LABELS[c]} ${fmtDur(d[c] * 60_000)}`).join(", ")}`);
    hits.push(hit);
    tip(hit, () =>
      d.active < 0.5
        ? `<strong>${fmtHour(d.hour)}–${fmtHour(d.hour + 1)}</strong><div class="muted">No activity</div>`
        : `<strong>${fmtHour(d.hour)}–${fmtHour(d.hour + 1)}</strong>
           <div class="muted">${fmtDur(d.active * 60_000)} on an average day</div>
           ${CATEGORIES.map((c) => `<div>${dotHtml(c)}${LABELS[c]}<b>${fmtDur(d[c] * 60_000)}</b></div>`).join("")}
           <div class="muted">${Math.round(d.switchRate)} switches an hour</div>`,
    );
    svg.append(hit);
  }
  rove(hits);
  root.replaceChildren(svg);
}

function roundedTop(x: number, y: number, w: number, hgt: number, r: number): string {
  const rr = Math.min(r, w / 2, hgt);
  return `M${x},${y + hgt} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + hgt} Z`;
}

function renderHeatmap(p: Patterns) {
  const grid = h("div", { class: "heatmap", role: "group", "aria-label": "Productive share by weekday and hour; hours without data are small dots, and hours that were mostly distraction are orange. Arrow keys move between hours." });
  const cells: HTMLElement[] = [];
  p.heatmap.forEach((row, wd) => {
    grid.append(h("span", {}, WEEKDAYS[wd]));
    row.forEach((cell, hr) => {
      const enough = cell.activeMs >= MIN_CELL_MS;
      const step = Math.min(RAMP_STEPS - 1, Math.floor((enough ? cell.productiveMs / cell.activeMs : 0) * RAMP_STEPS));
      const mostlyDistracting = enough && cell.distractingMs * 2 >= cell.activeMs;
      const el = h("span", { class: enough ? "hm-cell" : "hm-cell empty" }, h("span", { class: enough ? (mostlyDistracting ? "hm-dist" : `seq-${step}`) : "" }));
      speak(el, `${WEEKDAYS[wd]} ${fmtHour(hr)} to ${fmtHour(hr + 1)}: ${enough ? `${pct(cell.productiveMs, cell.activeMs)}% productive, ${pct(cell.distractingMs, cell.activeMs)}% distracting, ${fmtDur(cell.activeMs)} tracked` : "not enough data"}`);
      cells.push(el);
      tip(el, () =>
        enough
          ? `<strong>${WEEKDAYS[wd]} ${fmtHour(hr)}–${fmtHour(hr + 1)}</strong><div>${pct(cell.productiveMs, cell.activeMs)}% productive · ${pct(cell.distractingMs, cell.activeMs)}% distracting</div><div class="muted">${fmtDur(cell.activeMs)} tracked in range</div>`
          : `<strong>${WEEKDAYS[wd]} ${fmtHour(hr)}–${fmtHour(hr + 1)}</strong><div class="muted">Not enough data</div>`,
      );
      grid.append(el);
    });
  });
  grid.append(h("span"));
  for (let hr = 0; hr < 24; hr++) grid.append(h("span", { class: "hm-col" }, hr % 6 === 0 ? fmtHour(hr) : ""));
  rove(cells, 24);
  $("#heatmap").replaceChildren(grid);

  $("#heatmap-legend").replaceChildren(h("span", {}, "0%"), ...Array.from({ length: RAMP_STEPS }, (_, i) => h("span", { class: `ramp seq-${i}` })), h("span", {}, "100%"), h("span", { class: "ramp hm-dist" }), h("span", {}, "mostly distracting"));
}

// ---------- categories ----------

/// Everything the table could show; the filter box narrows it without asking Kairo again.
let allCategories: CategoryEntry[] = [];

function renderCategories(entries: CategoryEntry[]) {
  allCategories = entries;
  paintCategories();
}

function paintCategories() {
  const root = $("#categories");
  const query = $<HTMLInputElement>("#category-filter").value.trim().toLowerCase();
  const entries = query ? allCategories.filter((e) => e.label.toLowerCase().includes(query) || e.key.toLowerCase().includes(query)) : allCategories;
  $("#category-count").textContent = query ? `${entries.length} of ${allCategories.length}` : "";
  if (!entries.length) {
    root.replaceChildren(h("p", { class: "empty" }, query ? `No apps or sites match “${query}”.` : "Nothing tracked in the last 30 days yet."));
    return;
  }
  const rows = entries.map((e) => {
    const select = h("select", { "aria-label": `Category for ${e.label}` }) as HTMLSelectElement;
    for (const c of CATEGORIES) {
      const opt = h("option", { value: c }, LABELS[c]) as HTMLOptionElement;
      opt.selected = c === e.category;
      select.append(opt);
    }
    const dot = h("span", { class: `dot ${e.category}` });
    // During focus: "Auto" follows the category, so its wording shows what that means right now.
    const focus = h("select", { "aria-label": `During focus sessions, ${e.label} is` }) as HTMLSelectElement;
    const autoText = (c: Category) => (c === "distracting" ? "Blocked, as distracting" : "Allowed by its category");
    for (const [rule, text] of [["auto", autoText(e.category)], ["block", "Always block"], ["allow", "Never block"]] as const) {
      const opt = h("option", { value: rule }, text) as HTMLOptionElement;
      opt.selected = rule === e.focus;
      focus.append(opt);
    }
    focus.addEventListener("change", () => api.setFocusRule(e.key, focus.value as FocusRule));

    select.addEventListener("change", async () => {
      const c = select.value as Category;
      await api.setCategory(e.key, c);
      dot.className = `dot ${c}`;
      focus.options[0].textContent = autoText(c);
    });

    const recording = h("select", { "aria-label": `What Chrono records for ${e.label}` }) as HTMLSelectElement;
    for (const m of PRIVACY_MODES) {
      const opt = h("option", { value: m }, RECORDING[m]) as HTMLOptionElement;
      opt.selected = m === e.privacy;
      recording.append(opt);
    }
    recording.addEventListener("change", async () => {
      const m = recording.value as PrivacyMode;
      await api.setPrivacyRule(e.key, m);
      showPrivacyNotice(e, m);
    });

    const limit = minutesSelect(LIMIT_CHOICES, e.limitMin, `Daily limit for ${e.label}`);
    // Once there's a limit, it can block for the rest of the day instead of only notifying.
    const hard = h("input", { type: "checkbox", "aria-label": `Block ${e.label} once its limit is passed` }) as HTMLInputElement;
    hard.checked = e.limitHard;
    const hardToggle = h("label", { class: "hard-toggle", title: "Block it for the rest of the day once the limit is passed (games are never cut short)" }, hard, "Block");
    hardToggle.hidden = !e.limitMin;
    hard.addEventListener("change", () => api.setLimitHard(e.key, hard.checked));
    limit.addEventListener("change", async () => {
      await api.setLimit(e.key, Number(limit.value));
      hardToggle.hidden = limit.value === "0";
      if (limit.value === "0") hard.checked = false;
    });
    return h(
      "tr",
      {},
      h("td", {}, h("span", { class: "entry-name" }, dot, appIcon(e.key, e.label), e.label)),
      h("td", { class: "kind" }, e.kind),
      h("td", { class: "num" }, fmtDur(e.ms)),
      // `data-label` names a control when the table is narrow and its header is gone.
      h("td", { "data-label": "Category" }, select),
      // In a span, so the cell stays a table cell and lines up with the rest of its row.
      h("td", { "data-label": "Daily limit" }, h("span", { class: "limit-cell" }, limit, hardToggle)),
      h("td", { "data-label": "During focus" }, focus),
      h("td", { "data-label": "Recording" }, recording),
    );
  });
  root.replaceChildren(
    h(
      "table",
      { class: "table" },
      h(
        "thead",
        {},
        h("tr", {}, h("th", {}, "Name"), h("th", {}, "Type"), h("th", { class: "num" }, "Time"), h("th", {}, "Category"), h("th", {}, "Daily limit"), h("th", {}, "During focus"), h("th", {}, "Recording")),
      ),
      h("tbody", {}, ...rows),
    ),
  );
}

// ---------- goals ----------

const LIMIT_CHOICES = [0, 15, 30, 45, 60, 90, 120, 180, 240];
const PRODUCTIVE_CHOICES = [0, 60, 120, 180, 240, 300, 360, 480];
const BREAK_CHOICES = [0, 45, 60, 90, 120];
const DISTRACTING_CHOICES = [0, 15, 30, 45, 60, 90, 120, 180];
const WEEK_PRODUCTIVE_CHOICES = [0, 300, 600, 900, 1200, 1500, 1800, 2400];
/// A project's weekly target: an hour up to a full working week.
const PROJECT_TARGET_CHOICES = [0, 60, 120, 180, 300, 420, 600, 900, 1200, 1800, 2400];
const WEEK_DISTRACTING_CHOICES = [0, 120, 180, 300, 420, 600, 840];
/// The daily focus target: half an hour of sessions up to five hours.
const FOCUS_TARGET_CHOICES = [0, 30, 60, 90, 120, 180, 240, 300];

/// A minutes picker where 0 is "off"; a saved value outside the presets is kept as an option.
function minutesSelect(choices: number[], current: number, label: string, offText = "None"): HTMLSelectElement {
  const select = h("select", { "aria-label": label }) as HTMLSelectElement;
  const values = choices.includes(current) ? choices : [...choices, current].sort((a, b) => a - b);
  for (const m of values) {
    const opt = h("option", { value: String(m) }, m ? fmtDur(m * 60_000) : offText) as HTMLOptionElement;
    opt.selected = m === current;
    select.append(opt);
  }
  return select;
}

function renderGoalSettings(s: GoalSettings) {
  for (const [id, choices, current, kind] of [
    ["#goal-productive", PRODUCTIVE_CHOICES, s.productiveMin, "productive"],
    ["#goal-distracting", DISTRACTING_CHOICES, s.distractingMaxMin, "distracting"],
    ["#goal-week-productive", WEEK_PRODUCTIVE_CHOICES, s.weekProductiveMin, "week-productive"],
    ["#goal-week-distracting", WEEK_DISTRACTING_CHOICES, s.weekDistractingMaxMin, "week-distracting"],
    ["#goal-focus", FOCUS_TARGET_CHOICES, s.focusMin, "focus"],
  ] as const) {
    const fresh = minutesSelect([...choices], current, "", "Off");
    const select = $<HTMLSelectElement>(id);
    select.replaceChildren(...fresh.children);
    select.value = String(current);
    // Said either way, and put back when it didn't save: the select must not keep a goal that
    // Today and Week aren't using.
    select.dataset.saved = String(current);
    select.onchange = async () => {
      const out = $("#goal-status");
      try {
        await api.setGoal(kind, Number(select.value));
        out.textContent = "Saved";
        select.dataset.saved = select.value;
      } catch (e) {
        select.value = select.dataset.saved ?? String(current);
        out.textContent = `Couldn't save. ${why(e)}`;
      }
    };
  }
}

// ---------- privacy ----------

const PRIVACY_MODES: PrivacyMode[] = ["track", "hide_title", "ignore"];
const RECORDING: Record<PrivacyMode, string> = { track: "Record", hide_title: "Hide titles", ignore: "Don't record" };
const RETENTION_LABELS: Record<string, string> = { "0": "forever", "365": "1 year", "90": "90 days", "30": "30 days" };
let noticeKey = "";

function showPrivacyNotice(e: CategoryEntry, mode: PrivacyMode) {
  const box = $("#privacy-notice");
  const btn = $<HTMLButtonElement>("#privacy-notice-apply");
  disarmNotice();
  noticeKey = e.key;
  box.hidden = mode === "track";
  btn.hidden = false;
  if (mode === "hide_title") {
    $("#privacy-notice-text").textContent = `Chrono won't save window titles from ${e.label} from now on.`;
    btn.textContent = "Also clear titles already saved";
  } else if (mode === "ignore") {
    $("#privacy-notice-text").textContent = `Chrono won't record ${e.label} from now on.`;
    btn.textContent = "Also delete what's already recorded";
  }
}

const disarmNotice = confirmTwice(
  $<HTMLButtonElement>("#privacy-notice-apply"),
  () => "Press again to confirm",
  async () => {
    const text = $("#privacy-notice-text");
    try {
      const n = await api.applyPrivacyToPast(noticeKey);
      text.textContent = n ? `Done. ${n} recorded ${n === 1 ? "session" : "sessions"} changed.` : "Nothing already recorded needed changing.";
      $("#privacy-notice-apply").hidden = true;
      renderCategories(await api.categories());
    } catch (err) {
      text.textContent = `Couldn't change past data. ${why(err)}`;
    }
  },
);

/// Keeping history for less time deletes the overflow, so that waits for a confirmed click.
const retention = keepFor({
  select: $<HTMLSelectElement>("#retention"),
  apply: $<HTMLButtonElement>("#retention-apply"),
  status: $("#retention-status"),
  labels: RETENTION_LABELS,
  applyText: (label) => `Save and delete history older than ${label}`,
  armedText: "Press again to delete older history",
  changedText: "Saved. Older history deleted.",
  save: api.setRetention,
});
const renderRetention = retention.render;

/// Window titles are kept for less time than the history: older ones are blanked, the time kept.
const titleDays = keepFor({
  select: $<HTMLSelectElement>("#title-days"),
  apply: $<HTMLButtonElement>("#title-days-apply"),
  status: $("#title-days-status"),
  labels: { "0": "as long as the history", "365": "1 year", "90": "90 days", "30": "30 days", "7": "7 days" },
  applyText: (label) => `Save and clear titles older than ${label}`,
  armedText: "Press again to clear older titles",
  changedText: "Saved. Older titles cleared.",
  save: api.setTitleDays,
});

function deleteTarget(): { range: DeleteRange; date?: string; what: string } | null {
  const choice = $<HTMLSelectElement>("#delete-range").value;
  if (choice === "hour") return { range: "hour", what: "the last hour" };
  if (choice === "today") return { range: "day", what: "today" };
  if (choice === "all") return { range: "all", what: "all history" };
  if (!deleteDate) return null;
  return { range: "day", date: deleteDate, what: longDate(deleteDate) };
}

const longDate = (iso: string) => parseDate(iso).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });

let deleteDate = "";

function setDeleteDate(iso: string) {
  deleteDate = iso;
  const btn = $("#delete-date");
  btn.textContent = longDate(iso);
  btn.setAttribute("aria-label", `Day to delete: ${longDate(iso)}`);
}

const deleteCalendar = calendar({
  anchor: $("#delete-date-pick"),
  trigger: $<HTMLButtonElement>("#delete-date"),
  label: "Day to delete",
  totals: api.dayTotals,
  selected: () => deleteDate,
  min: () => firstDay,
  max: todayIso,
  onPick: (iso) => {
    setDeleteDate(iso);
    disarmDelete();
  },
});
$("#delete-date").addEventListener("click", () => deleteCalendar.toggle());

$<HTMLSelectElement>("#delete-range").addEventListener("change", (e) => {
  $("#delete-date-pick").hidden = (e.target as HTMLSelectElement).value !== "day";
  if (!deleteDate) setDeleteDate(shiftDate(todayIso(), -1));
  disarmDelete();
  $("#delete-status").textContent = "";
});

const disarmDelete = confirmTwice(
  $<HTMLButtonElement>("#delete-run"),
  () => `Press again to delete ${deleteTarget()?.what ?? "it"}`,
  async () => {
    const out = $("#delete-status");
    const target = deleteTarget();
    if (!target) {
      out.textContent = "Pick a day first.";
      return;
    }
    try {
      const n = await api.deleteHistory(target.range, target.date);
      out.textContent = n ? `Deleted ${target.what}.` : `Nothing was recorded for ${target.what}.`;
      if (selectedDay && (target.range === "all" || target.date === selectedDay)) selectedDay = null;
      renderCategories(await api.categories());
      refreshStatus();
    } catch (err) {
      out.textContent = `Couldn't delete. ${why(err)}`;
    }
  },
);

// ---------- status ----------

let status: { app: string | null; sinceMs: number | null; tracking: boolean } | null = null;

let focusSession: FocusSession | null = null;

async function refreshStatus() {
  const before = focusSession;
  try {
    [status, focusSession] = await Promise.all([api.status(), api.focus()]);
  } catch {
    status = null;
  }
  paintStatus();
  // A session that ran out on its own: the lists drawn while it ran still call it in progress.
  if (before && !focusSession) reloadSessionViews();
}

/// Time left in a session; a pause holds it still.
function focusLeft(s: FocusSession, now = Date.now()): number {
  const pausedNow = s.pausedAt === null ? 0 : now - s.pausedAt;
  return s.startMs + s.plannedMs + s.pausedMs + pausedNow - now;
}

/// Kairo closes a finished session within seconds; until the next poll, treat it as over here.
/// The session the Tasks block was drawn for: its task (null for none), or undefined with no
/// session. A session that starts, ends or runs out redraws it, wherever it was started from.
let shownTaskSession: string | null | undefined;

const runningFocus = () => (focusSession && (focusSession.pausedAt !== null || focusLeft(focusSession) > 0) ? focusSession : null);

/// The sidebar's focus box: start buttons when idle, a countdown while a session runs.
/// A session the sidebar was asked for and hasn't started yet (see `startSoon`).
let pendingStart: { timer: number; from: HTMLButtonElement } | null = null;

function paintFocus() {
  const running = runningFocus();
  // A session started some other way while a start waits here takes its place.
  if (running && pendingStart) {
    window.clearTimeout(pendingStart.timer);
    pendingStart = null;
  }
  $("#focus-idle").hidden = !!running || !!pendingStart;
  $("#focus-pending").hidden = !pendingStart;
  $("#focus-active").hidden = !running;
  if (running) {
    const left = focusLeft(running);
    const paused = running.pausedAt !== null;
    // "Paused" rides in the small label so the countdown stays on one line.
    $("#focus-active-label").textContent = paused ? "Focus session · paused" : "Focus session";
    $("#focus-left").textContent = paused ? fmtElapsed(left) : `${fmtElapsed(left)} left`;
    $("#focus-progress").style.width = `${(1 - left / running.plannedMs) * 100}%`;
  }
  if (view === "focus") paintTimer();
  tasksFollowFocus();
}

/// After any change to the session: repaint, and reload the views that list sessions.
function focusChanged(s: FocusSession | null) {
  focusSession = s;
  paintFocus();
  reloadSessionViews();
}

/// Reloads the views that list sessions.
function reloadSessionViews() {
  if (view === "today" && selectedDay === null) load("today");
  if (view === "focus") load("focus");
}

/// Starts a session, or with Pomodoro ticked a cycle whose rounds are this long.
const startFocus = async (minutes: number, label?: string, task?: string) => {
  if (!($("#timer-pomodoro") as HTMLInputElement).checked) return focusChanged(await api.startFocus(minutes, label, task));
  await api.startPomodoro(minutes, undefined, label, task);
  focusChanged(await api.focus());
};
const controlFocus = async (action: FocusAction, minutes?: number) => focusChanged((await api.controlFocus(action, minutes)).session);

/// How long a finished strict-mode wait stays good for its confirming click (matches Kairo's).
const STRICT_CONFIRM_MS = 2 * 60_000;

/// Strict mode answers "end early" with a time to come back. The button counts down to it, then
/// asks for the confirming click, then goes back to normal if that never comes.
function holdButton(btn: HTMLButtonElement, readyAt: number) {
  const label = btn.dataset.label ?? btn.textContent ?? "";
  btn.dataset.label = label;
  window.clearInterval(Number(btn.dataset.timer));
  const tick = () => {
    const left = readyAt - Date.now();
    if (left > 0) {
      btn.disabled = true;
      btn.textContent = `Strict mode: wait ${Math.ceil(left / 1000)}s`;
    } else if (left > -STRICT_CONFIRM_MS) {
      btn.disabled = false;
      btn.textContent = `Confirm: ${label.toLowerCase()}`;
    } else {
      releaseButton(btn);
    }
  };
  btn.dataset.timer = String(window.setInterval(tick, 500));
  tick();
}

function releaseButton(btn: HTMLButtonElement) {
  window.clearInterval(Number(btn.dataset.timer));
  if (btn.dataset.label !== undefined) btn.textContent = btn.dataset.label;
  delete btn.dataset.label;
  btn.disabled = false;
}

async function endEarly(btn: HTMLButtonElement) {
  const result = await api.controlFocus("stop");
  if (result.waitUntil) {
    holdButton(btn, result.waitUntil);
    return;
  }
  releaseButton(btn);
  focusChanged(result.session);
}

/// How long the sidebar waits before a session it was asked for begins: one click there starts
/// blocking, and strict mode makes that hard to leave, so the click can be taken back first.
const START_HOLD_MS = 4000;

/// Calls off a start that's still waiting; the keyboard goes back to the button that asked.
function undoStart() {
  if (!pendingStart) return;
  const { timer, from } = pendingStart;
  window.clearTimeout(timer);
  pendingStart = null;
  const onUndo = document.activeElement === $("#focus-undo");
  paintFocus();
  if (onUndo) from.focus();
}

function startSoon(minutes: number, from: HTMLButtonElement) {
  const error = $("#focus-error");
  error.hidden = true;
  const timer = window.setTimeout(async () => {
    const onUndo = document.activeElement === $("#focus-undo");
    pendingStart = null;
    try {
      await startFocus(minutes);
      if (onUndo) $<HTMLButtonElement>("#focus-stop").focus();
    } catch (err) {
      paintFocus();
      error.textContent = `Couldn't start it. ${why(err)}`;
      error.hidden = false;
      if (onUndo) from.focus();
    }
  }, START_HOLD_MS);
  pendingStart = { timer, from };
  $("#focus-pending-label").textContent = `Starting ${minutes}m…`;
  paintFocus();
  $<HTMLButtonElement>("#focus-undo").focus();
}

for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-focus]")) {
  btn.addEventListener("click", () => startSoon(Number(btn.dataset.focus), btn));
}
$("#focus-undo").addEventListener("click", undoStart);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && pendingStart) undoStart();
});
$<HTMLButtonElement>("#focus-stop").addEventListener("click", (e) => endEarly(e.currentTarget as HTMLButtonElement));
$("#focus-left").addEventListener("click", () => $<HTMLButtonElement>('[data-view="focus"]').click());

// ---------- focus page ----------

const TIMER_STEP_MIN = 5;
const TIMER_MAX_MIN = 240;
const TIMER_KEY = "kairo.timerMinutes";

/// The length picked for the next session, remembered between visits when storage allows.
let timerMinutes = (() => {
  try {
    const saved = Number(localStorage.getItem(TIMER_KEY));
    return saved >= TIMER_STEP_MIN && saved <= TIMER_MAX_MIN ? saved : 25;
  } catch {
    return 25;
  }
})();

function setTimerMinutes(minutes: number) {
  timerMinutes = Math.min(TIMER_MAX_MIN, Math.max(TIMER_STEP_MIN, minutes));
  try {
    localStorage.setItem(TIMER_KEY, String(timerMinutes));
  } catch {
    // Not remembered this time; nothing else depends on it.
  }
  paintTimer();
}

/// The big timer: the chosen length while idle, the countdown and controls while running.
/// Whether the watch last showed a session about to end, so its finish can pulse.
let watchRan = false;

/// The big timer's digits; an hour or more ("1:30:00") is set smaller, so it stays inside the ring.
function setTimerTime(text: string) {
  const time = $("#timer-time");
  time.textContent = text;
  time.classList.toggle("hours", text.split(":").length > 2);
}

function paintTimer() {
  const running = runningFocus();
  $("#timer-setup").hidden = !!running;
  $("#timer-run").hidden = !running;
  const time = $("#timer-time");
  if (!running) {
    $("#timer-eyebrow").textContent = "Focus";
    $("#timer-title").textContent = "Start a focus session";
    setTimerTime(fmtElapsed(timerMinutes * 60_000));
    time.classList.remove("paused");
    $("#timer-sub").textContent = "";
    $("#timer-minutes").textContent = `${timerMinutes} min`;
    paintPomodoroPlan();
    const ring = $("#timer-ring");
    ring.innerHTML = watchSvg(1, 1, false);
    // A session that just ran out gives the watch one pulse.
    if (watchRan) ring.classList.add("pulse");
    watchRan = false;
    for (const b of document.querySelectorAll<HTMLButtonElement>("[data-minutes]")) b.setAttribute("aria-pressed", String(Number(b.dataset.minutes) === timerMinutes));
    $<HTMLButtonElement>("#timer-less").disabled = timerMinutes <= TIMER_STEP_MIN;
    $<HTMLButtonElement>("#timer-more").disabled = timerMinutes >= TIMER_MAX_MIN;
    return;
  }
  const left = focusLeft(running);
  const paused = running.pausedAt !== null;
  // The round is said on the watch itself, under the time, where the eye already is.
  const round = cycle && !cycle.onBreak ? `Round ${cycle.round} of ${cycle.rounds}` : "";
  $("#timer-eyebrow").textContent = paused ? "Focus · paused" : "Focus · in progress";
  $("#timer-title").textContent = running.label ?? "Focusing";
  setTimerTime(fmtElapsed(left));
  time.classList.toggle("paused", paused);
  const sub = paused ? (round ? "Paused" : "Paused. Distraction nudges are off until you resume.") : `Ends at ${fmtClock(Date.now() + left)}`;
  // On a line of its own (the watch's small text keeps line breaks).
  $("#timer-sub").textContent = round ? `${round}\n${sub}` : sub;
  const ring = $("#timer-ring");
  ring.classList.remove("pulse");
  ring.innerHTML = watchSvg(left, running.plannedMs, paused);
  watchRan = left <= 1_000;
  $("#timer-pause").textContent = paused ? "Resume" : "Pause";
  $<HTMLButtonElement>("#timer-extend").disabled = running.plannedMs >= TIMER_MAX_MIN * 60_000;
}

const focusedMs = (b: FocusBlock) => Math.max(0, b.end - b.start - b.pausedMs);

// ---------- scheduled focus ----------

const SCHEDULE_LENGTHS = [30, 45, 60, 90, 120, 180, 240];

/// The slot whose block list is open for changing, if any.
let editingSlot: number | null = null;
/// Apps and sites Kairo has seen, to pick block lists from; fetched when first needed.
let blockChoices: { key: string; label: string }[] | null = null;
/// The saved block lists, as last shown.
let savedLists: BlockList[] = [];
/// The window layouts a mode can choose, as last read.
let modeLayouts: ModeLayouts = { saved: [], cant: null };

const blockLabel = (key: string) => blockChoices?.find((c) => c.key === key)?.label ?? key.slice(key.indexOf(":") + 1);

async function loadBlockChoices() {
  blockChoices ??= (await api.categories().catch(() => [])).map((c) => ({ key: c.key, label: c.label }));
}

/// Apps and sites as removable tags, with a field to add one Kairo has seen; `save` gets the list
/// after each change, and `say` reports a name it can't find.
function keyPicker(keys: string[], save: (keys: string[]) => void, say: (text: string) => void, id: string) {
  const chips = keys.map((key) => {
    const x = h("button", { class: "link-btn", "aria-label": `Stop blocking ${blockLabel(key)}` }, "×");
    x.addEventListener("click", () => save(keys.filter((k) => k !== key)));
    return h("span", { class: "slot-chip" }, blockLabel(key), x);
  });
  const listId = `block-choices-${id}`;
  const input = h("input", { class: "filter", list: listId, placeholder: "Add an app or site", "aria-label": "Add an app or site", autocomplete: "off" }) as HTMLInputElement;
  const options = h(
    "datalist",
    { id: listId },
    ...(blockChoices ?? []).filter((c) => !keys.includes(c.key)).map((c) => h("option", { value: c.label }, c.key.startsWith("site:") ? "Site" : "App")),
  );
  input.addEventListener("change", () => {
    const text = input.value.trim().toLowerCase();
    const found = (blockChoices ?? []).find((c) => c.label.toLowerCase() === text || c.key === text);
    if (!found) {
      say(text ? "Pick an app or site Kairo has seen." : "");
      return;
    }
    save([...keys, found.key]);
  });
  return h("div", { class: "slot-chips" }, ...chips, input, options);
}

function renderSchedule(slots: FocusSlot[]) {
  foldState("schedule", countOf(slots.length, "schedule"));
  const root = $("#schedule-list");
  if (!slots.length) {
    root.replaceChildren();
    return;
  }
  root.replaceChildren(
    ...slots.map((s) => {
      const remove = h("button", { class: "link-btn" }, "Remove") as HTMLButtonElement;
      confirmTwice(remove, () => "Press again to remove", async () => renderSchedule(await api.removeFocusSlot(s.id)));
      const change = h("button", { class: "link-btn", "aria-expanded": String(editingSlot === s.id) }, editingSlot === s.id ? "Done" : "Change");
      change.addEventListener("click", async () => {
        editingSlot = editingSlot === s.id ? null : s.id;
        await loadBlockChoices();
        renderSchedule(await api.focusSchedule());
      });
      const blocks = s.list
        ? `Blocks your “${s.list}” list`
        : s.blocks
          ? `Blocks only ${s.blocks.map(blockLabel).join(", ")}`
          : "Blocks distracting apps and sites";
      return h(
        "div",
        { class: "history-row schedule-row" },
        h("span", { class: "history-time" }, `${clockOf(s.startMin)}–${clockOf(s.startMin + s.minutes)}`),
        h(
          "span",
          { class: "history-label" },
          h("span", { class: s.label ? "" : "muted" }, s.label ?? "Scheduled focus"),
          h("span", { class: "schedule-blocks muted" }, `${blocks} · `, change),
        ),
        h("span", { class: "history-len" }, daysText(s.days)),
        remove,
        ...(editingSlot === s.id ? [slotBlocksEditor(s)] : []),
      );
    }),
  );
}

/// Under a slot: whether it blocks as usual, a saved list or its own, each change saved.
function slotBlocksEditor(s: FocusSlot) {
  const status = h("span", { class: "muted" });
  const run = async (change: () => Promise<FocusSlot[]>) => {
    try {
      renderSchedule(await change());
    } catch (err) {
      status.textContent = why(err);
    }
  };
  // "Only these" with nothing on the list yet blocks as usual until something's added.
  const only = s.blocks !== null || s.list !== null || pendingOnly === s.id;
  const own = s.blocks ?? [];
  const usual = h("button", { "aria-pressed": String(!only) }, "Distracting apps and sites");
  const mine = h("button", { "aria-pressed": String(only) }, "Only these");
  usual.addEventListener("click", () => {
    pendingOnly = null;
    run(async () => (await api.setSlotList(s.id, null), api.setSlotBlocks(s.id, null)));
  });
  mine.addEventListener("click", async () => {
    if (only) return;
    pendingOnly = s.id;
    renderSchedule(await api.focusSchedule());
  });
  const box = h("div", { class: "slot-blocks" }, h("div", { class: "range", role: "group", "aria-label": "What it blocks" }, usual, mine));
  if (only) {
    // A saved list, or one of its own.
    if (savedLists.length) {
      const which = h("select", { "aria-label": "Which list" }, h("option", { value: "" }, "Its own list"), ...savedLists.map((l) => h("option", { value: l.name }, l.name))) as HTMLSelectElement;
      which.value = s.list ?? "";
      which.addEventListener("change", () => {
        pendingOnly = which.value ? null : s.id;
        run(() => api.setSlotList(s.id, which.value || null));
      });
      box.append(h("label", { class: "field" }, "Use", which));
    }
    if (s.list) {
      box.append(h("p", { class: "muted" }, `Blocks what your “${s.list}” list holds; change it under Block lists below.`));
    } else {
      const save = (keys: string[]) => {
        pendingOnly = keys.length ? null : s.id;
        run(() => api.setSlotBlocks(s.id, keys.length ? keys : null));
      };
      box.append(
        keyPicker(own, save, (t) => (status.textContent = t), `slot-${s.id}`),
        h("p", { class: "muted" }, own.length ? "Only these are blocked while this slot runs; everything else is let through." : "Add what this slot should block. Until then it blocks as usual."),
      );
    }
  }
  box.append(status);
  return box;
}

/// The slot just switched to "Only these", before anything is on its list.
let pendingOnly: number | null = null;

/// The saved block lists, each renamed or changed in place, and the list sessions started by hand
/// block.
function renderBlockLists(b: BlockLists) {
  savedLists = b.lists;
  foldState("lists", countOf(b.lists.length, "list"));
  const status = $("#block-list-status");
  const run = async (change: () => Promise<BlockLists>) => {
    try {
      const next = await change();
      renderBlockLists(next);
      status.textContent = "";
      // A slot's summary and a mode name their list, which may have been renamed or removed.
      renderSchedule(await api.focusSchedule());
      renderModes(await api.focusModes(), next.lists.map((l) => l.name), modeLayouts);
    } catch (err) {
      status.textContent = why(err);
    }
  };
  const fallback = h("select", { id: "default-block-list", "aria-label": "Sessions you start block" }, h("option", { value: "" }, "Distracting apps and sites"), ...b.lists.map((l) => h("option", { value: l.name }, `Your “${l.name}” list`))) as HTMLSelectElement;
  fallback.value = b.default ?? "";
  // Beside Start focus, say when a session will block a list rather than everything distracting.
  const note = $("#focus-blocks-note");
  note.hidden = !b.default;
  note.textContent = b.default ? `Blocks your “${b.default}” list. Choose another under Block lists, or name one in the label.` : "";
  fallback.addEventListener("change", () => run(() => api.setDefaultBlockList(fallback.value || null)));
  $("#default-block-list").replaceWith(fallback);
  $("#block-lists").replaceChildren(
    ...b.lists.map((l, i) => {
      const name = h("input", { class: "filter block-list-name", value: l.name, maxlength: "40", "aria-label": "List name" }) as HTMLInputElement;
      name.addEventListener("change", () => run(() => api.saveBlockList(l.name, name.value, l.keys)));
      const remove = h("button", { class: "link-btn" }, "Remove") as HTMLButtonElement;
      confirmTwice(remove, () => "Press again to remove", () => run(() => api.removeBlockList(l.name)));
      const picker = keyPicker(l.keys, (keys) => run(() => api.saveBlockList(l.name, l.name, keys)), (t) => (status.textContent = t), `list-${i}`);
      return h(
        "div",
        { class: "block-list" },
        h("div", { class: "row-buttons" }, name, remove),
        picker,
        ...(l.keys.length ? [] : [h("p", { class: "muted" }, "Empty, so anything using it blocks as usual.")]),
      );
    }),
  );
}

$("#block-list-add").addEventListener("click", async () => {
  const name = $<HTMLInputElement>("#block-list-name");
  try {
    renderBlockLists(await api.saveBlockList(null, name.value, []));
    name.value = "";
    $("#block-list-status").textContent = "";
  } catch (err) {
    $("#block-list-status").textContent = why(err);
  }
});

/// The add row: day toggles (weekdays to start), and the lengths to choose from.
function setUpScheduleForm() {
  $("#schedule-days").replaceChildren(
    ...WEEKDAYS.map((day, i) => {
      const button = h("button", { class: "day-toggle", "aria-pressed": String(i < 5), title: day }, day.slice(0, 2));
      button.addEventListener("click", () => button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true")));
      return button;
    }),
  );
  const length = $<HTMLSelectElement>("#schedule-length");
  length.replaceChildren(...SCHEDULE_LENGTHS.map((m) => h("option", { value: String(m) }, fmtDur(m * 60_000))));
  length.value = "120";
  $("#schedule-add").addEventListener("click", async () => {
    const days = [...$("#schedule-days").children].reduce((bits, b, i) => (b.getAttribute("aria-pressed") === "true" ? bits | (1 << i) : bits), 0);
    const [h24, m] = $<HTMLInputElement>("#schedule-start").value.split(":").map(Number);
    const label = $<HTMLInputElement>("#schedule-label").value.trim() || null;
    try {
      renderSchedule(await api.addFocusSlot(days, (h24 || 0) * 60 + (m || 0), Number(length.value), label));
      $<HTMLInputElement>("#schedule-label").value = "";
      $("#schedule-status").textContent = "";
    } catch (err) {
      $("#schedule-status").textContent = why(err);
    }
  });
}
setUpScheduleForm();
setUpQuietForm();
setUpModeForm(() => savedLists.map((l) => l.name), () => modeLayouts);

/// The pomodoro cycle as the Focus page last read it, and when that was, so a break's countdown can
/// run on between reads.
let cycle: PomodoroStatus | null = null;
let cycleReadAt = 0;
const breakActions = {
  skip: async () => {
    await api.skipPomodoroBreak();
    focusChanged(await api.focus());
  },
  end: async () => {
    await api.controlFocus("stop");
    focusChanged(await api.focus());
  },
};
function paintBreak() {
  const shown = cycle?.onBreak ? { ...cycle, breakLeftMs: Math.max(0, cycle.breakLeftMs - (Date.now() - cycleReadAt)) } : cycle;
  renderBreak($("#pomodoro-break"), shown, breakActions);
}
window.setInterval(() => view === "focus" && cycle?.onBreak && paintBreak(), 10_000);

/// The lengths a cycle starts with: the break, the long break and the rounds before it. The round
/// itself is the length picked on the timer.
const pomodoroFields = { breakMin: "#pomodoro-break-min", longMin: "#pomodoro-long-min", rounds: "#pomodoro-rounds" } as const;
let pomodoroWorkMin = 25;
/// The breaks and rounds as last read or saved, for the line that says what a cycle will run.
let pomodoroLengths: PomodoroLengths | null = null;

/// "Rounds of 50m with 5m breaks, and a 15m break after every 4, until you end it.": shown while
/// "Rounds with breaks" is ticked, so what Start focus will run is said before it runs.
function paintPomodoroPlan() {
  const plan = $("#pomodoro-plan");
  const l = pomodoroLengths;
  plan.hidden = !($("#timer-pomodoro") as HTMLInputElement).checked || !l;
  foldState("rounds", ($("#timer-pomodoro") as HTMLInputElement).checked ? "On" : "Off");
  if (l) plan.textContent = `Rounds of ${timerMinutes}m with ${l.breakMin}m breaks, and a ${l.longMin}m break after every ${l.rounds}, until you end it.`;
}
$("#timer-pomodoro").addEventListener("change", paintPomodoroPlan);
$("#pomodoro-goto").addEventListener("click", () => jumpTo("timer-pomodoro"));

async function showPomodoroLengths() {
  try {
    const l = await api.pomodoroLengths();
    pomodoroWorkMin = l.workMin;
    pomodoroLengths = l;
    paintPomodoroPlan();
    for (const [key, sel] of Object.entries(pomodoroFields)) $<HTMLInputElement>(sel).value = String(l[key as keyof typeof pomodoroFields]);
  } catch {
    // The fields stay as they were.
  }
}
for (const sel of Object.values(pomodoroFields)) {
  $<HTMLInputElement>(sel).addEventListener("change", async () => {
    const value = (key: keyof typeof pomodoroFields) => Number($<HTMLInputElement>(pomodoroFields[key]).value) || 0;
    try {
      const saved = await api.setPomodoroLengths({ workMin: pomodoroWorkMin, breakMin: value("breakMin"), longMin: value("longMin"), rounds: value("rounds") });
      for (const [key, s] of Object.entries(pomodoroFields)) $<HTMLInputElement>(s).value = String(saved[key as keyof typeof pomodoroFields]);
      pomodoroLengths = saved;
      paintPomodoroPlan();
      // Saving starts nothing, and says where starting is.
      flash($("#pomodoro-status"), "Saved");
    } catch {
      $("#pomodoro-status").textContent = "Couldn't save";
    }
  });
}

function renderFocusPage(o: FocusOverview) {
  cycle = o.cycle;
  cycleReadAt = Date.now();
  void showPomodoroLengths();
  paintBreak();
  paintTimer();
  renderWrapUp($("#focus-wrapup"), o.wrapUp, api.dismissFocusWrapup);
  renderFocusTarget($("#focus-target"), o.target);
  const finished = o.all.sessions ? `${Math.round((o.all.completed / o.all.sessions) * 100)}%` : "—";
  $("#focus-stats").replaceChildren(
    stat("Today", String(o.today.sessions), o.today.sessions ? fmtDur(o.today.focusedMs) : ""),
    stat("This week", String(o.week.sessions), o.week.sessions ? fmtDur(o.week.focusedMs) : ""),
    stat("All time", String(o.all.sessions), o.all.sessions ? fmtDur(o.all.focusedMs) : ""),
    stat("Finished in full", finished, o.all.sessions ? `${o.all.completed} of ${o.all.sessions}` : ""),
  );

  const root = $("#focus-history");
  if (!o.recent.length) {
    root.replaceChildren(h("p", { class: "empty" }, "No focus sessions yet. Pick a length above and press Start focus."));
    return;
  }
  const today = todayIso();
  const days = new Map<string, FocusBlock[]>();
  for (const b of o.recent) {
    const day = isoDate(new Date(b.start));
    days.set(day, [...(days.get(day) ?? []), b]);
  }
  const live = runningFocus();
  root.replaceChildren(
    ...[...days].map(([day, blocks]) =>
      h(
        "div",
        { class: "history-day" },
        h("h3", {}, day === today ? "Today" : day === shiftDate(today, -1) ? "Yesterday" : longDate(day)),
        ...blocks.map((b) => {
          const inProgress = !!live && b.start === live.startMs;
          const state = inProgress ? "In progress" : b.completed ? "Finished" : "Ended early";
          return h(
            "div",
            { class: "history-row" },
            h("span", { class: "history-time" }, `${fmtClock(b.start)}–${inProgress ? "now" : fmtClock(b.end)}`),
            h("span", { class: `history-label${b.label ? "" : " muted"}` }, b.label ?? "Focus session"),
            h("span", { class: "history-len" }, fmtGoal(focusedMs(b))),
            h("span", { class: `history-state ${inProgress ? "live" : b.completed ? "done" : "cut"}` }, state),
          );
        }),
      ),
    ),
  );
}

for (const b of document.querySelectorAll<HTMLButtonElement>("[data-minutes]")) {
  b.addEventListener("click", () => setTimerMinutes(Number(b.dataset.minutes)));
}
$("#timer-less").addEventListener("click", () => setTimerMinutes(timerMinutes - TIMER_STEP_MIN));
$("#timer-more").addEventListener("click", () => setTimerMinutes(timerMinutes + TIMER_STEP_MIN));
/// The Focus page's Tasks block: a pick of Ledger's open tasks to start a session on.
async function drawTasks(tasks?: Task[]) {
  const running = runningFocus();
  shownTaskSession = running ? running.task : undefined;
  renderTaskPicker($("#focus-tasks"), tasks ?? (await api.tasks()), running ? { task: running.task } : null, taskActions);
}

function tasksFollowFocus() {
  const running = runningFocus();
  if (view === "focus" && (running ? running.task : undefined) !== shownTaskSession) void drawTasks();
}

const taskActions: PickerActions = {
  // For the length picked on the timer, like Start focus; the page then reloads, tasks and all.
  start: (id) => startFocus(timerMinutes, undefined, id),
  openLedger: () => api.openLedger(),
};
// Tasks change in Ledger, the palette and on other computers.
listen("kairo:tasks", () => view === "focus" && drawTasks());
// The backend closed or started a session by itself.
listen("kairo:focus", () => refreshStatus());

$("#timer-start").addEventListener("click", async () => {
  const label = $<HTMLInputElement>("#timer-label");
  const error = $("#timer-error");
  error.hidden = true;
  try {
    await startFocus(timerMinutes, label.value.trim() || undefined);
    label.value = "";
  } catch (err) {
    // A start that was refused (strict mode guarding a session, say) says so, the label kept.
    error.textContent = `Couldn't start it. ${why(err)}`;
    error.hidden = false;
  }
});
$<HTMLInputElement>("#timer-label").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $<HTMLButtonElement>("#timer-start").click();
});
$("#timer-pause").addEventListener("click", () => controlFocus(runningFocus()?.pausedAt != null ? "resume" : "pause"));
$("#timer-extend").addEventListener("click", () => controlFocus("extend", TIMER_STEP_MIN));
$<HTMLButtonElement>("#timer-stop").addEventListener("click", (e) => endEarly(e.currentTarget as HTMLButtonElement));

function paintStatus() {
  paintFocus();
  const el = $("#status");
  if (!status) {
    el.textContent = "";
    el.className = "status";
    return;
  }
  const live = status.tracking && status.app && status.sinceMs;
  el.className = live ? "status live" : "status";
  // The app name gets its own line so long names truncate instead of wrapping into the timer.
  const lines = !status.tracking ? ["Paused"] : live ? [status.app!, fmtElapsed(Date.now() - status.sinceMs!)] : ["Idle"];
  el.replaceChildren(h("span", { class: "status-text" }, ...lines.map((l) => h("span", { title: l }, l))));
}

// ---------- wiring ----------

if (IS_MAC) {
  $("#block-explainer").textContent =
    "Blocked apps are hidden behind a Chrono window, and with the browser extension, blocked sites show a Chrono page instead. Closing the launchers stops new games from starting.";
  // A Mac lets Kairo ask Safari, Chrome and the like which page they show, so the extension is
  // only needed for blocking sites.
  $("#ext-intro").textContent =
    "Chrono asks Safari, Chrome, Brave, Edge, Vivaldi and Arc which site is in front, and reads it from Firefox's and Opera's address bar, so sites are tracked without the extension; macOS asks once per browser, and once for Accessibility, whether that's OK. The extension adds blocking distracting sites during focus sessions. It sends only the domain, never the page or what you type, and only to Kairo on this computer.";
}
if (IS_LINUX) {
  // Linux browsers don't describe their address bar to other apps unless a screen reader is on.
  $("#ext-intro").textContent =
    "Without it, Chrono guesses sites from window titles, which misses most pages in Brave and Chrome. The extension tells Chrono the exact site instead, and blocks distracting sites during focus sessions. It sends only the domain, never the page or what you type, and only to Kairo on this computer.";
  // Kairo sees other apps through X11 or, on Wayland, through GNOME or KDE Plasma themselves.
  $("#block-explainer").textContent =
    "Blocked apps are minimized behind a Chrono window, and with the browser extension, blocked sites show a Chrono page instead. On Wayland desktops other than GNOME and KDE Plasma, Kairo sees and hides only apps running through XWayland, as most games do.";
}

type View = "today" | "week" | "focus" | "patterns" | "categories" | "settings";
/// In sidebar order, for Ctrl+1 to Ctrl+6.
const VIEWS: View[] = ["today", "week", "focus", "patterns", "categories", "settings"];
let view: View = "today";

async function load(v: View = view) {
  try {
    if (v === "today") {
      firstDay = await api.firstDay();
      // Before anything is recorded, Today is a welcome rather than an empty dashboard.
      const firstRun = firstDay === null;
      $("#view-today").classList.toggle("first-run", firstRun);
      $("#welcome").hidden = !firstRun;
      if (firstRun) return;
      const date = selectedDay ?? undefined;
      const [day, goals, focusBlocks, away, projectTimes] = await Promise.all([api.day(date), api.goals(date), api.focusBlocks(date), api.away(date), api.projectTimes(date)]);
      shownFocus = focusBlocks;
      // The day's meetings, from midnight to the next midnight; none when no calendar is connected.
      const first = parseDate(selectedDay ?? todayIso());
      const next = new Date(first.getFullYear(), first.getMonth(), first.getDate() + 1);
      meetingsFailed = false;
      shownMeetings = await api.calendarEvents(first.getTime(), next.getTime()).catch(() => {
        meetingsFailed = true;
        return [] as CalendarEvent[];
      });
      renderToday(day);
      renderGoals(goals, selectedDay === null);
      renderAway(away);
      renderProjectTimes("today-projects", projectTimes, "day", date);
    }
    if (v === "week") {
      firstDay ??= await api.firstDay();
      $("#week-notes-box").hidden = span !== "week";
      if (span !== "week") {
        const first = span === "year" ? selectedYear : selectedMonth;
        renderPeriod(await (span === "year" ? api.year(first ?? undefined) : api.month(first ?? undefined)));
        // A month or year counts its weeks in the stats; the box is for one week's goals.
        $("#week-goals").hidden = true;
        renderPeriodNotes(await api.notesBetween(first ?? undefined, span));
      } else {
        renderPeriod(await api.week(selectedWeek ?? undefined));
        renderWeekGoals(await api.weekGoals(selectedWeek ?? undefined));
        $("#period-notes-box").hidden = true;
        renderWeekNotes(await api.weekNotes(selectedWeek ?? undefined));
      }
    }
    if (v === "patterns") renderPatterns(await api.patterns(rangeDays));
    if (v === "categories") renderCategories(await api.categories());
    if (v === "focus") {
      paintTimer();
      renderFocusPage(await api.focusOverview());
      await drawTasks();
      // Blocking and break reminders sit with the rest of setting focus up, not on Settings.
      const blocking = await api.focusBlocking();
      $<HTMLInputElement>("#block-enabled").checked = blocking.enabled;
      $<HTMLInputElement>("#block-strict").checked = blocking.strict;
      $<HTMLInputElement>("#block-launchers").checked = blocking.launchers;
      $<HTMLInputElement>("#block-bump").checked = blocking.bump;
      paintBlockingState();
      const breaks = $<HTMLSelectElement>("#break-every");
      breaks.replaceChildren(...minutesSelect(BREAK_CHOICES, await api.breakMinutes(), "", "Never").children);
      paintRestState(Number(breaks.value));
      breaks.onchange = async () => {
        const out = $("#break-status");
        try {
          await api.setBreakMinutes(Number(breaks.value));
          paintRestState(Number(breaks.value));
          flash(out, "Saved");
        } catch (e) {
          out.textContent = `Couldn't save. ${why(e)}`;
        }
      };
      // Slots name the apps, sites and saved lists they block, so those come first.
      await loadBlockChoices();
      const blocks = await api.blockLists();
      renderBlockLists(blocks);
      renderSchedule(await api.focusSchedule());
      modeLayouts = await readModeLayouts();
      renderModes(await api.focusModes(), blocks.lists.map((l) => l.name), modeLayouts);
    }
    if (v === "settings") {
      renderBrowsers(await api.browsers());
      renderRetention(await api.retention());
      await loadQuietHours().catch(() => {});
      titleDays.render(await api.titleDays());
      renderGoalSettings(await api.goalSettings());
      renderCalendar(await api.calendar());
      renderProjects(await api.projects());
      await refreshExtension();
      $<HTMLInputElement>("#nudges-enabled").checked = await api.nudgesEnabled();
      const evening = await api.eveningSummary();
      $<HTMLInputElement>("#evening-enabled").checked = evening.enabled;
      $<HTMLInputElement>("#evening-time").value = `${String(Math.floor(evening.minute / 60)).padStart(2, "0")}:${String(evening.minute % 60).padStart(2, "0")}`;
    }
  } catch (e) {
    const target = { today: "#today-timeline", week: "#week-chart", focus: "#focus-history", patterns: "#insights", categories: "#categories", settings: "#settings-status" }[v];
    $(target).replaceChildren(h("p", { class: "empty" }, `Couldn't read your data. ${why(e)}`));
  }
}

/// Switches to a view and loads it; resolves once it's filled.
function showView(next: View): Promise<void> {
  view = next;
  for (const t of document.querySelectorAll<HTMLButtonElement>("[data-view]")) void (t.dataset.view === next ? t.setAttribute("aria-current", "page") : t.removeAttribute("aria-current"));
  for (const sec of document.querySelectorAll<HTMLElement>(".view")) sec.hidden = sec.id !== `view-${next}`;
  // Each view starts at its top, not wherever the last one was scrolled to.
  window.scrollTo(0, 0);
  return load();
}

for (const tab of document.querySelectorAll<HTMLButtonElement>("[data-view]")) {
  tab.addEventListener("click", () => showView(tab.dataset.view as View));
}

for (const btn of document.querySelectorAll<HTMLButtonElement>("#range button")) {
  btn.addEventListener("click", () => {
    rangeDays = Number(btn.dataset.days);
    for (const b of document.querySelectorAll("#range button")) b.setAttribute("aria-pressed", String(b === btn));
    load("patterns");
  });
}

$("#day-prev").addEventListener("click", () => goToDay(shiftDate(shownDay(), -1)));
$("#day-next").addEventListener("click", () => goToDay(shiftDate(shownDay(), 1)));
$("#day-today").addEventListener("click", () => goToDay(null));
const dayCalendar = calendar({
  anchor: $("#today-date-pick"),
  trigger: $<HTMLButtonElement>("#today-date"),
  label: "Pick a day",
  totals: api.dayTotals,
  selected: shownDay,
  min: () => firstDay,
  max: todayIso,
  onPick: goToDay,
});
$("#today-date").addEventListener("click", () => dayCalendar.toggle());

// Kairo is an app, not a page: no browser menu on right-click, and no reload, find, print or
// view-source shortcuts. Development builds keep them for debugging.
const BROWSER_KEYS = new Set(["r", "f", "g", "p", "u", "j", "h", "s"]);
if (import.meta.env.PROD) {
  document.addEventListener("contextmenu", (e) => {
    if (!(e.target as HTMLElement).closest("input, textarea")) e.preventDefault();
  });
  document.addEventListener("keydown", (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.key === "F5" || e.key === "F7" || (ctrl && BROWSER_KEYS.has(e.key.toLowerCase()))) e.preventDefault();
  });
}

/// Ctrl+1 to Ctrl+6 open the views in sidebar order.
document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
  const next = VIEWS[Number(e.key) - 1];
  if (!next) return;
  e.preventDefault();
  $<HTMLButtonElement>(`[data-view="${next}"]`).click();
});

/// Reports come every 30 seconds while the browser runs, so a couple of minutes' silence means
/// the browser is closed or the extension isn't installed.
const EXTENSION_QUIET_MS = 2 * 60_000;

async function refreshExtension() {
  const el = $("#ext-status");
  try {
    const s = await api.extensionStatus();
    const ago = s.lastReportMs === null ? null : Date.now() - s.lastReportMs;
    const connected = ago !== null && ago < EXTENSION_QUIET_MS;
    el.className = `ext-status${connected ? " connected" : ""}`;
    el.textContent = !s.listening
      ? "Chrono can't listen for the extension: another program is using port 47613."
      : connected
        ? `Connected. Last heard ${fmtAgo(ago!)}.`
        : ago === null
          ? "Not connected yet. Once it's installed, open the browser and this turns green."
          : `Last heard ${fmtAgo(ago)}. Is the browser open?`;
  } catch (err) {
    el.textContent = `Couldn't check the extension. ${why(err)}`;
  }
}

const fmtAgo = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s ago` : `${fmtDur(ms)} ago`);

/// One button per installed browser: it opens the extensions page and copies the folder's location.
function renderBrowsers(browsers: { id: string; name: string }[]) {
  const note = $("#ext-note");
  if (!browsers.length) {
    $("#ext-browsers").replaceChildren(h("span", { class: "muted" }, "No Brave, Chrome, Edge or Vivaldi found. Use the folder below with any Chromium browser."));
    return;
  }
  $("#ext-browsers").replaceChildren(
    ...browsers.map((b) => {
      const btn = h("button", { class: "btn" }, `Open ${b.name} extensions`);
      btn.addEventListener("click", async () => {
        try {
          const folder = await api.openExtensionsPage(b.id);
          try {
            await navigator.clipboard.writeText(folder);
            note.textContent = `Opened ${b.name}. The folder location is copied: click Load unpacked and press ${IS_MAC ? "⌘V" : "Ctrl+V"}.`;
          } catch {
            note.textContent = `Opened ${b.name}. Click Load unpacked and choose ${folder}`;
          }
        } catch (err) {
          note.textContent = `Couldn't open ${b.name}. ${why(err)}`;
        }
      });
      return btn;
    }),
  );
}

$("#ext-open").addEventListener("click", async () => {
  try {
    await api.openExtensionFolder();
    $("#ext-note").textContent = "";
  } catch (err) {
    $("#ext-note").textContent = `Couldn't open it. ${why(err)}`;
  }
});

$("#category-filter").addEventListener("input", paintCategories);

// ---------- command palette ----------

/// Shows the view, and for Today or Week the date, the command palette asked for, and for
/// Settings the control to land on. The request
/// waits in Kairo until taken: a window opened for it is still loading when it's made.
async function followNavigation() {
  const target = await api.takeNavigation().catch(() => null);
  if (!target) return;
  const { view: next, date, target: control } = target;
  if (next === "today") selectedDay = date && date < todayIso() ? date : null;
  if (next === "week") {
    setSpan("week");
    selectedWeek = date && mondayOf(date) < mondayOf(todayIso()) ? mondayOf(date) : null;
  }
  // Waits for the view's own load, so the control exists and is filled before the jump.
  await showView(next as View);
  if (control) jumpTo(control);
}

listen("kairo:navigate", () => followNavigation());
// Kairo's settings window can change what Chrono's Settings shows too.
listen("kairo:settings", () => view === "settings" && load());

/// Blocking's header says whether it is on, and strict, while the fold is closed.
function paintBlockingState() {
  const on = $<HTMLInputElement>("#block-enabled").checked;
  const pause = $<HTMLInputElement>("#block-bump").checked;
  foldState("blocking", on ? `On${$<HTMLInputElement>("#block-strict").checked ? " · strict" : ""}${pause ? " · pause" : ""}` : pause ? "Pause only" : "Off");
}

/// Rest reminders' header: how long before one, or off.
function paintRestState(min: number) {
  foldState("rest", min === 0 ? "Off" : min % 60 === 0 ? `Every ${min / 60} h` : `Every ${min} min`);
}

for (const [id, which] of [["#block-enabled", "enabled"], ["#block-launchers", "launchers"], ["#block-strict", "strict"], ["#block-bump", "bump"]] as const) {
  $<HTMLInputElement>(id).addEventListener("change", async (e) => {
    const box = e.target as HTMLInputElement;
    try {
      await api.setFocusBlocking(which, box.checked);
      $("#block-note").textContent = "";
      paintBlockingState();
    } catch (err) {
      // Strict mode keeps these as they are mid-session.
      box.checked = !box.checked;
      $("#block-note").textContent = why(err);
    }
  });
}

/// Welcome links open another view and bring the relevant control into sight.
for (const link of document.querySelectorAll<HTMLButtonElement>("[data-goto]")) {
  link.addEventListener("click", async () => {
    $<HTMLButtonElement>(`[data-view="${link.dataset.goto}"]`).click();
    await load(link.dataset.goto as View);
    const found = document.querySelector<HTMLElement>(link.dataset.gotoTarget ?? "");
    const target = found && shownControl(found);
    target?.scrollIntoView({ block: "center" });
    target?.focus();
  });
}

setUpWalkthrough(() => $<HTMLButtonElement>('[data-view="settings"]').click());

$("#welcome-demo").addEventListener("click", async () => {
  try {
    await api.seedDemo();
    load("today");
  } catch (e) {
    // Said where the button is, since the page is still the welcome.
    $("#welcome-demo-status").textContent = `Couldn't load the demo data. ${why(e)}`;
  }
});

$("#week-prev").addEventListener("click", () => stepPeriod(-1));
$("#week-next").addEventListener("click", () => stepPeriod(1));
$("#week-this").addEventListener("click", backToNow);

/// Switching keeps roughly the same time in view: the month of the week shown, or the week of
/// the month's 1st.
for (const btn of document.querySelectorAll<HTMLButtonElement>("#span button")) {
  btn.addEventListener("click", () => {
    const next = btn.dataset.span === "month" ? "month" : btn.dataset.span === "year" ? "year" : "week";
    if (next === span) return;
    // The first day of what's shown now, or null for the present.
    const from = { week: selectedWeek, month: selectedMonth, year: selectedYear }[span];
    setSpan(next);
    if (next === "year") goToYear(from && yearStart(from));
    else if (next === "month") goToMonth(from && monthStart(from));
    else goToWeek(from && mondayOf(from));
  });
}

/// The week's notes save when a field is left; the week shown is the one they belong to.
for (const id of ["#week-note-well", "#week-note-change"]) {
  $(id).addEventListener("change", async () => {
    const status = $("#week-notes-status");
    try {
      await api.setWeekNotes(shownWeek(), $<HTMLTextAreaElement>("#week-note-well").value, $<HTMLTextAreaElement>("#week-note-change").value);
      status.textContent = "Saved";
    } catch (err) {
      status.textContent = `Couldn't save. ${why(err)}`;
    }
  });
}

/// Whether ← → and T step through days; a single key that acts on its own can be turned off.
const DAY_KEYS = "chrono.day-keys";
const dayKeysOn = () => {
  try {
    return localStorage.getItem(DAY_KEYS) !== "off";
  } catch {
    return true;
  }
};
$<HTMLInputElement>("#day-keys").checked = dayKeysOn();
$<HTMLInputElement>("#day-keys").addEventListener("change", (e) => {
  try {
    localStorage.setItem(DAY_KEYS, (e.target as HTMLInputElement).checked ? "on" : "off");
  } catch {
    // The choice then lasts until the window closes.
  }
});

/// ←/→ step a day on Today and a week or month on Week; T jumps back to the present.
document.addEventListener("keydown", (e) => {
  if ((view !== "today" && view !== "week") || e.altKey || e.ctrlKey || e.metaKey || !dayKeysOn()) return;
  // Inputs, dropdowns and the charts' own arrow keys keep theirs.
  if ((e.target as HTMLElement).closest("input, select, textarea, [role=combobox], [role=listbox], [data-rove]")) return;
  const step = (n: number) => (view === "today" ? goToDay(shiftDate(shownDay(), n)) : stepPeriod(n));
  if (e.key === "ArrowLeft") step(-1);
  else if (e.key === "ArrowRight") step(1);
  else if (e.key === "t" || e.key === "T") (view === "today" ? goToDay(null) : backToNow());
  else return;
  e.preventDefault();
});

$("#heads-up-dismiss").addEventListener("click", async () => {
  await api.dismissHeadsUp();
  $("#heads-up").hidden = true;
});

// A switch that couldn't be saved flips back and says why, as focus blocking's does.
$<HTMLInputElement>("#nudges-enabled").addEventListener("change", async (e) => {
  const box = e.target as HTMLInputElement;
  $("#nudge-status").textContent = "";
  try {
    await api.setNudgesEnabled(box.checked);
  } catch (err) {
    box.checked = !box.checked;
    $("#nudge-status").textContent = `Couldn't change it. ${why(err)}`;
  }
});

/// The evening summary's toggle and time save together, whichever changed.
for (const id of ["#evening-enabled", "#evening-time"]) {
  $(id).addEventListener("change", async () => {
    const [h24, m] = $<HTMLInputElement>("#evening-time").value.split(":").map(Number);
    const out = $("#evening-status");
    try {
      await api.setEveningSummary($<HTMLInputElement>("#evening-enabled").checked, (h24 || 0) * 60 + (m || 0));
      out.textContent = "";
    } catch (e) {
      out.textContent = `Couldn't save. ${why(e)}`;
    }
  });
}

$("#evening-test").addEventListener("click", async () => {
  const out = $("#evening-status");
  try {
    await api.testEveningSummary();
    out.textContent = "Sent. Check your notifications.";
  } catch (e) {
    out.textContent = `Couldn't send. ${why(e)}`;
  }
});

$("#nudge-test").addEventListener("click", async () => {
  const out = $("#nudge-status");
  try {
    await api.testNudge();
    out.textContent = "Sent. Check your notifications.";
  } catch (e) {
    out.textContent = `Couldn't send. ${why(e)}`;
  }
});

function renderCalendar(c: CalendarStatus) {
  const box = $<HTMLTextAreaElement>("#calendar-urls");
  if (document.activeElement !== box) box.value = c.urls.join("\n");
  const read = c.readMs ? `Read at ${fmtClock(c.readMs)}: ${c.events} ${c.events === 1 ? "meeting" : "meetings"} in these four weeks.` : "";
  $("#calendar-status").textContent = !c.urls.length ? "" : [read, c.error ?? ""].filter(Boolean).join(" ") || "Not read yet.";
}

$("#calendar-save").addEventListener("click", async () => {
  const out = $("#calendar-status");
  out.textContent = "Reading…";
  try {
    renderCalendar(await api.setCalendar($<HTMLTextAreaElement>("#calendar-urls").value));
  } catch (err) {
    out.textContent = why(err);
  }
});

// The meetings that have passed are kept for a year; this clears them, after a second press.
confirmTwice(
  $<HTMLButtonElement>("#calendar-forget"),
  () => "Press again to forget them",
  async () => {
    const out = $("#calendar-status");
    try {
      const n = await api.forgetPastMeetings();
      out.textContent = n ? `Forgot ${n} past ${n === 1 ? "meeting" : "meetings"}.` : "No past meetings were kept.";
      load("today");
    } catch (err) {
      out.textContent = why(err);
    }
  },
);

/// The sidebar's choice of whose time to show, while more than one computer is combined.
function renderComputerPick(sync: SyncState) {
  const others = sync.computers.filter((c) => !c.thisOne);
  $("#computer-pick").hidden = !combinedWithOthers(sync);
  const pick = $<HTMLSelectElement>("#shown-computer");
  pick.replaceChildren(
    h("option", { value: "all" }, "All computers"),
    h("option", { value: "this" }, `This one (${sync.name})`),
    ...others.map((c) => h("option", { value: c.id }, c.name)),
  );
  pick.value = sync.shown;
  // A computer that left the folder falls back to everyone's time.
  if (pick.value !== sync.shown) pick.value = "all";
}

$<HTMLSelectElement>("#shown-computer").addEventListener("change", async (e) => {
  await api.setShownComputer((e.target as HTMLSelectElement).value);
  load();
});
api.sync().then(renderComputerPick, () => {});
// Kairo's settings can change who is combined while Chrono is open in the background, and other
// computers can join the folder.
window.addEventListener("focus", () => api.sync().then(renderComputerPick, () => {}));
// Window layouts are saved from the palette and Kairo's settings, so the modes read them again.
window.addEventListener("focus", async () => {
  if (view !== "focus") return;
  const next = await refreshModeLayouts(modeLayouts, () => savedLists.map((l) => l.name));
  if (next) modeLayouts = next;
});
listen("kairo:sync", () => {
  api.sync().then(renderComputerPick, () => {});
  load();
});
$("#open-kairo-settings").addEventListener("click", () => api.openDashboard("settings"));

$("#demo-load").addEventListener("click", async () => {
  try {
    const n = await api.seedDemo();
    $("#demo-status").textContent = `Loaded ${n} demo sessions. Open Patterns to see insights.`;
    load();
  } catch (err) {
    $("#demo-status").textContent = `Couldn't load the demo data. ${why(err)}`;
  }
});
$("#demo-clear").addEventListener("click", async () => {
  try {
    const n = await api.clearDemo();
    $("#demo-status").textContent = `Removed ${n} demo sessions.`;
    load();
  } catch (err) {
    $("#demo-status").textContent = `Couldn't remove the demo data. ${why(err)}`;
  }
});

let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => lastPatterns && view === "patterns" && renderHourly(lastPatterns), 100);
});

setInterval(() => {
  // Past days don't change, so only the live day needs refreshing.
  if (view === "today" && selectedDay === null) load("today");
}, REFRESH_MS);
setInterval(refreshStatus, STATUS_POLL_MS);
// Settings shows whether the extension is talking; keep that current while it's open.
setInterval(() => view === "settings" && refreshExtension(), STATUS_POLL_MS);
// The elapsed counter ticks locally between polls.
setInterval(paintStatus, 1000);

renderLegends();
refreshStatus();
load();
followNavigation();
followTheme();
document.querySelector(".wordmark")?.insertAdjacentHTML("afterbegin", logo("chrono", 30));
// Kairo is one window: this goes back to its dashboard.
$("#back-to-kairo").addEventListener("click", () => api.openDashboard());
useDropdowns();
