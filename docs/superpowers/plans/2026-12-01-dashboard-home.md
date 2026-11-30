# Dashboard Home Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The dashboard's Home shows the day as a timeline with a small dial, app links, and ways to focus, join a meeting or run a focus mode.

**Architecture:** A pure module decides what goes on the day (reusing `ledger-free.ts`), a view module draws it and keeps keyboard focus, and `dashboard.ts` only reads and wires. Two small Rust commands join a meeting and run a mode.

**Tech Stack:** Rust (Tauri 2, rusqlite), TypeScript with Vitest, one stylesheet.

**Spec:** `docs/superpowers/specs/2026-12-01-dashboard-home-design.md` (mockup linked there)

## Global Constraints

- No new dependency. Windows, macOS and Linux; Linux is checked only by CI.
- The Settings tab doesn't change.
- The page never receives a meeting's address.
- Home refreshes every 30 s while shown; it redraws only what changed and never moves keyboard focus or scroll.
- WCAG 2.2 AA, full keyboard use, reduced motion respected. Colours only from the tokens; accents from `--app`. No uppercase label above a heading. Never `<select>` or date fields without Kairo's controls.
- UI text plain, short, everyday English.
- No test opens a link, starts a focus session in a running copy of Kairo or moves windows. Don't run the app.
- Run `cargo` from PowerShell in `src-tauri`. Work on `main`; no version bump, tag or push.

## Review Focus

1. A refresh redraws while the keyboard is on a task's Focus button: it stays on that task's button, or on a safe control if the task left, never on a tick (Task 3).
2. A slow earlier refresh finishing late never overwrites a newer one (Task 4).
3. Several 15-minute items back to back: no block covers another (Task 2).
4. A meeting that began before the timeline's start is shown from the start, with its real times in words (Task 2).
5. Before the working day, after it, and hours the settings give badly (`dayHours` falls back): a sensible timeline each time (Task 2).

---

### Task 1: Join a meeting and run a mode from the dashboard

**Files:**
- Modify: `src-tauri/src/calendar.rs`, `src-tauri/src/commands.rs`, `src-tauri/src/lib.rs`, `src/api.ts`
- Test: `calendar.rs` tests module

**Interfaces:**
- Produces: `calendar::link_of(conn: &Connection, start_ms: i64, title: &str) -> rusqlite::Result<Option<String>>`
- Produces: `get_calendar_events` items gain `joinable: bool`; TS `CalendarEvent { startMs; endMs; title; joinable?: boolean }`
- Produces: `join_meeting(start_ms, title)` and `run_focus_mode(name)` commands; `api.joinMeeting(startMs: number, title: string): Promise<void>`, `api.runFocusMode(name: string): Promise<void>`

- [ ] **Step 1: Write the failing test** in `calendar.rs`, using the module's existing way of inserting events:
  `a_meeting_to_join_is_found_by_its_start_and_title`: with two events at the same start, "A" with link `https://meet.google.com/abc` and "B" with none, `link_of(start, "A")` is that link; `link_of(start, "B")`, `link_of(start + 1, "A")` and `link_of(start, "C")` are `None`. Two "A"s at one start, only the second with a link, still gives the link.
- [ ] **Step 2: Run** `cargo test calendar` — Expected: `link_of` not found.
- [ ] **Step 3: Implement.** `link_of` queries `calendar_events` for that exact start and title with a non-null link. `join_meeting` opens it with `platform::open_path`; errors: "That meeting has no call to join." and "Couldn't open your browser.". `run_focus_mode` calls `palette::perform(&app, &conn, &index, &Action::RunMode(name, None))`, taking the same state as `palette_run`, so strict mode, apps and layout behave as in the palette. Register both; add the API methods.
- [ ] **Step 4: Run** `cargo test` — Expected: all pass.
- [ ] **Step 5: Commit** — `The dashboard can join a meeting and run a focus mode`

---

### Task 2: What goes on the day

**Files:**
- Create: `src/home-day.ts`, `src/home-day.test.ts`

**Interfaces:**
- Consumes: `busySpans`, `freeGaps`, `suggest`, `placedSpan`, `Hours` from `./ledger-free`; `CalendarEvent`, `Task` from `./api`
- Produces:

```ts
export type Block =
  | { kind: "meeting"; startMs: number; endMs: number; meetings: CalendarEvent[] }
  | { kind: "placed" | "fit"; startMs: number; endMs: number; task: Task };
export type DayPlan = {
  mode: "day" | "quiet" | "after";
  fromMs: number; toMs: number;
  blocks: Block[];          // by start
  first: Task | null;       // the earliest task block still to come
  untimed: Task[];          // due or overdue with no block, in the order given
  freeMs: number; plannedMs: number;
};
export function planHome(tasks: Task[], events: CalendarEvent[], now: number, hours: Hours): DayPlan;
export const PX_PER_MIN = 1.25, MIN_BLOCK_PX = 22;
export function layoutBlocks(blocks: Block[], fromMs: number): { top: number; height: number }[];
```

Rules: `after` when `now` is at or past the working day's end (no blocks; `untimed` is every due or overdue open task). Otherwise `quiet` when no open task is due or overdue, and then fits come from the other open tasks with an estimate. `fromMs` is the later of the current hour's start and the working day's start; `toMs` the day's end. Meetings of 20 h or more are ignored; those outside `[fromMs, toMs]` are left out; those crossing an edge keep their real times in `meetings` and are clipped in the block. Meetings that overlap (touching doesn't count) share one block. A task already placed (`placedSpan`) is `placed`, never also `fit`. `freeMs` totals `freeGaps`; `plannedMs` totals task blocks. `layoutBlocks`: top from minutes after `fromMs`, height at least `MIN_BLOCK_PX`, and a block never starts above the bottom of the one before.

- [ ] **Step 1: Write the failing tests**, with fixed local times on 1 Dec 2026, hours 09:00–18:00, now 10:40:
  - `fits today's tasks around meetings`: meetings 11:00–11:30 and 14:30–15:30; due tasks A 30 min (overdue), B 120 min, C 15 min, D no estimate, in that order → blocks: C `fit` 10:40; meeting 11:00; A 11:30; B 12:00; meeting 14:30. `first.id === "C"`, `untimed` is D, `fromMs` is 10:00.
  - `a placed task keeps its reminder time` (reminder 16:00, estimate 30 → one `placed` block at 16:00, no `fit` for it).
  - `a task too long for every gap has no time yet`.
  - `overlapping meetings share a block, touching ones don't`.
  - `a meeting begun before the timeline starts there and keeps its times` (09:30–10:30 → block `startMs` 10:00, `meetings[0].startMs` 09:30); one ending 09:50 and an all-day one are absent.
  - `with nothing due, other tasks fill the gaps` (`mode === "quiet"`, an undated 30 min task is `fit`).
  - `before the day starts the timeline begins with it` (now 07:10 → `fromMs` 09:00).
  - `after the day there is no timeline` (now 18:00 → `after`, `blocks` empty, due task in `untimed`).
  - `short blocks never cover each other`: three consecutive 15 min blocks → each `top >= previous.top + previous.height`.
- [ ] **Step 2: Run** `npm test -- home-day` — Expected: module not found.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test -- home-day` — Expected: pass.
- [ ] **Step 5: Commit** — `Home works out what the day holds`

---

### Task 3: Drawing the day

**Files:**
- Create: `src/home-view.ts`, `src/home-view.test.ts`
- Modify: `src/styles.css` (new rules beside the dashboard's)

**Interfaces:**
- Consumes: Task 2's types and `layoutBlocks`; `dialSvg`, `logo` from `./logos`
- Produces:

```ts
export type HomeActions = {
  done(id: string): void; open(id: string): void; focus(id: string): void;
  join(m: CalendarEvent): void; startMode(name: string): void;
  add(): void; plan(): void; openChrono(): void; resume(): void;
};
export type DayView = { plan: DayPlan; modes: FocusMode[]; running: boolean; now: number; reminder: string; usualMs: number | null; doneToday: Task[] };
export function drawDay(main: HTMLElement, side: HTMLElement, v: DayView, act: HomeActions): void;
export function drawDial(root: HTMLElement, total: DayTotal | null, tracking: boolean, large: boolean, act: Pick<HomeActions, "openChrono" | "resume">): void;
export function modeSays(m: FocusMode): string;
```

Behaviour: the timeline is an `ol` in time order, `aria-label="Today, hour by hour"`, with hour marks, the time gone hatched and a now line (both decorative). Each task block has a tick (`aria-label` `Mark “T” done`), the name as a button (`Open “T” in Ledger`), the start time and length, "Overdue" where it is, and **Focus** (absent while `running`). A meeting block names each meeting with its times and **Join** when `joinable`. Quiet fits say "tomorrow", the day, or "no date". Side, in order: **Start with** (heading "Nothing is due" with **Add a task** when quiet) ; **No time yet** (5, then "N more in Ledger"); **Modes** with `modeSays` and **Start** (part omitted with none); **Left today** (free and planned time, `loadLine`, `reminder`, the Plan button when anything is due). In `after`, `main` shows the large dial's place and "Done today". `modeSays`: "50 min · blocks Social · opens 2 apps · layout Desk", each part only if set ("opens Word" for one app).
`drawDial`: shares from `productiveMs`, `distractingMs`, neutral as the rest; centre the productive share; beside it "1h 32m today" and "64% productive"; pressing the dial calls `openChrono` (test it); paused: "Paused" and a **Resume** button; nothing tracked: "Nothing tracked yet today"; the large one adds the three times.
Redraws: `drawDay` leaves the DOM alone when nothing but `now` changed (it only moves the now line). Every control carries `data-key` (`focus:<id>`, `tick:<id>`, `open:<id>`, `join:<startMs>:<title>`, `mode:<name>`); after a redraw focus returns to the same key; if gone, to the same task's name button, else the `main` element (`tabindex="-1"`); never to a tick or another task's control; focus outside is left alone.

- [ ] **Step 1: Write the failing tests** (jsdom): one test per behaviour sentence above, including `keeps the keyboard on the same control after a redraw`, `never lands on a tick or another task when the task has gone`, `leaves the page alone when only the time moved` (same node identity), `offers Join only where there is a call`, `hides Focus while a session runs`, `says what a mode does` (exact strings above), `paused offers Resume`.
- [ ] **Step 2: Run** `npm test -- home-view` — Expected: module not found.
- [ ] **Step 3: Implement**, with `h` and `glyph` as `dashboard.ts` uses them. Styles: hour rules `--rule`, meetings a `--chrono` tint and border, fits dashed `--ledger` on `--raised`, now line `--ribbon`, short blocks one line.
- [ ] **Step 4: Run** `npm test -- home-view` — Expected: pass.
- [ ] **Step 5: Commit** — `Home's timeline, dial and side column`

---

### Task 4: Home uses them

**Files:**
- Modify: `dashboard.html`, `src/dashboard.ts`, `src/dashboard.test.ts`, `src/styles.css`, `DESIGN.md`, `README.md` (the dashboard paragraph), `docs/device-checklist.md`

**Interfaces:**
- Consumes: Tasks 1–3; `api.status`, `api.dayTotals`, `api.tasks`, `api.focus`, `api.calendarEvents`, `api.ledgerSettings`, `api.focusModes`, `api.focusUsual`, `dayHours`

Markup: the date and time move under `#dash-title` (no longer above it); `#home-dial` sits beside the title (Home only); `#tab-home` holds the focus strip, `nav#app-bar` (aria-label "Apps"), then `#home-day` and `aside#home-side`. `#today`, `#app-tiles`, `#dash-hint`, `#plan-day` and the code only they used (`line`, `hint`, `tryToday`, `TRIES`, Today's list) go, with their CSS. The page's width is 1040px, one column under 700px.
App bar: Chrono, Ledger, Command palette and App ring, each with `logo(...)` (`kairo` for the ring), the last two with their keys from settings. The keyboard starts on Start with's button when there is one, else the first app.
Reading: each read fails on its own, keeping what that part last showed; a later refresh's result is never overwritten by an earlier one; a failed action says why in a status line (`role="status"`), such as the strict mode refusal. Ticking a task redraws and moves focus to the next task's tick, else `#home-day`.

- [ ] **Step 1: Rewrite the Home tests** in `dashboard.test.ts` for the new page: replace those about chips, hints, `tryToday` and the Today list; keep the title, focus strip, tab and settings tests. Add: `names the four apps with their keys and opens them`; `shows today's timeline and starts focus on the first task` (`api.startFocus` called with that task id); `runs a mode and says why when refused` (`api.runFocusMode` rejects "Strict mode is on…" → status shows it); `joins a meeting by its start and title`; `a part that can't be read keeps the rest`; `an older refresh finishing late changes nothing` (resolve the first `api.tasks` after the second).
- [ ] **Step 2: Run** `npm test -- dashboard` — Expected: the new tests fail.
- [ ] **Step 3: Implement.** In `DESIGN.md`, rewrite the "dashboard's Home is the exception" paragraph to describe the timeline, Chrono's small dial and the app links with their drawings. Checklist: a new "Dashboard Home" section with steps for the timeline against a real calendar, Focus, Join, Start (a mode with a layout), tick, paused/Resume, nothing due, after hours, the keyboard over a 30 s refresh, the smallest window, and a light theme; remove steps about the old chips and hints.
- [ ] **Step 4: Run** `npm test`, `npm run build`, and `cargo test` in PowerShell — Expected: all pass.
- [ ] **Step 5: Commit** — `Home shows the day and lets you start it`
