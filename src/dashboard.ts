import { jumpTo } from "./jump";
import "./fonts";
import "./styles.css";
import { listen } from "@tauri-apps/api/event";
import { api, type CalendarEvent, type DayTotal, type FocusMode, type FocusSession, type LedgerSettings, type Status, type Task } from "./api";
import { cancelShortcutRecording, loadKairoSettings, shortcutKeys, wireKairoSettings } from "./kairo-settings";
import { useDropdowns } from "./dropdown";
import { planHome } from "./home-day";
import { drawDay, drawDial, type HomeActions } from "./home-view";
import { clockName, dayHours, USUAL_DAY } from "./ledger-free";
import { type AppName, greeting, logo } from "./logos";
import { $, followTheme, h, savedTimerMinutes } from "./ui";

// Kairo's dashboard: the day on Home, with Chrono's dial, a link to each app and what to start
// on, and the settings that belong to all of Kairo.

/// An app in Kairo. Home's app bar has a link for each, with its drawing and, for one opened by
/// its keys, those keys; App settings (on the Settings tab) a row for each that has settings, so a
/// new app is one more entry here: its settings are either on its own screen (`open`, an Open
/// button) or a section of Kairo's settings (`show`, the id of the control a Show button brings
/// into view).
interface KairoApp {
  id: string;
  name: string;
  logo: AppName;
  /// The shortcut that opens it from anywhere ("Alt+Space"), for one opened by its keys.
  keys?: () => Promise<string>;
  open: () => Promise<unknown>;
  settings?: { covers: string; open: () => void; finds?: Find[] } | { covers: string; show: string };
}

/// A setting kept in an app's own window, for "Find a setting" to find: its name as the app
/// words it, other words it may be looked for by, and how to open the app on it.
interface Find {
  name: string;
  words: string;
  open: () => void;
}

/// Chrono's settings and where each is: the view it's on and the control to land on.
const CHRONO_FINDS: Find[] = (
  [
    ["Daily and weekly goals", "goal target productive distracting cap week", "settings", "goal-productive"],
    ["Daily focus target", "goal focus streak", "settings", "goal-focus"],
    ["Projects", "project keywords weekly target", "settings", "project-name"],
    ["Calendar", "meetings events ics address", "settings", "calendar-urls"],
    ["Browser extension", "sites chrome brave edge firefox", "settings", "ext-open"],
    ["Focus blocking", "block blocked distracting apps sites launchers", "focus", "block-enabled"],
    ["Strict mode", "end early wait blocking", "focus", "block-strict"],
    ["Pause before distracting apps", "wait speed bump friction pause distracting outside focus", "focus", "block-bump"],
    ["Rest reminders", "break breaks reminder rest", "focus", "break-every"],
    ["Focus nudges", "nudge notification distracted", "settings", "nudges-enabled"],
    ["Evening summary", "notification daily recap", "settings", "evening-enabled"],
    ["Quiet hours", "pause tracking schedule night weekend private off", "settings", "quiet-start"],
    ["Keep history for", "retention privacy older days forever", "settings", "retention"],
    ["Erase tracked time", "delete history clear remove privacy", "settings", "delete-range"],
    ["Demo data", "sample made-up try", "settings", "demo-load"],
    ["Keyboard", "arrow keys shortcuts days weeks", "settings", "day-keys"],
    ["Rounds and breaks", "pomodoro long break rounds", "focus", "pomodoro-break-min"],
    ["Focus schedule", "scheduled sessions weekly automatic", "focus", "schedule-start"],
    ["Block lists", "blocking list apps sites", "focus", "block-list-name"],
    ["Categories and limits", "category productive neutral distracting daily limit privacy hide title ignore", "categories", undefined],
  ] as const
).map(([name, words, view, target]) => ({ name, words, open: () => api.openChrono(view, target) }));

/// Today's local date, as Kairo's commands take it ("2026-10-29").
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const APPS: KairoApp[] = [
  {
    id: "chrono",
    name: "Chrono",
    logo: "chrono",
    open: () => api.openChrono(),
    settings: {
      covers: "Goals, privacy, projects, calendar, browser extension, nudges, evening summary, focus blocking, breaks and demo data",
      open: () => api.openChrono("settings"),
      finds: CHRONO_FINDS,
    },
  },
  {
    id: "ledger",
    name: "Ledger",
    logo: "ledger",
    open: () => api.openLedger(),
    settings: {
      covers: "Reminders, the morning and evening nudges, and your working day",
      open: () => api.openLedger("settings"),
    },
  },
  {
    id: "palette",
    name: "Command palette",
    logo: "palette",
    keys: async () => (await api.paletteSettings()).shortcut,
    open: () => api.openPalette(),
    settings: { covers: "Shortcut, suggestions and files", show: "palette-record" },
  },
  {
    id: "ring",
    name: "App ring",
    logo: "kairo",
    keys: async () => (await api.ringSettings()).shortcut,
    open: () => api.openRing(),
    settings: { covers: "Shortcut, and what's on it", show: "ring-record" },
  },
];

const COUNT_WORDS = ["Nothing", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];

/// The day in one line: what is left, or that nothing is.
export function dayTitle(left: number): string {
  if (left === 0) return "Nothing due today.";
  return `${left <= 10 ? COUNT_WORDS[left] : left} ${left === 1 ? "thing" : "things"} left today.`;
}

/// The day's line when everything on it is already late: "left today" would hide that.
export function overdueTitle(left: number): string {
  return `${left <= 10 ? COUNT_WORDS[left] : left} ${left === 1 ? "thing" : "things"} overdue.`;
}

/// The title Home had last, put back at once on returning from Settings.
let homeTitle = "";

// ---------- reading ----------

/// The refresh started last. Each refresh reads everything again; each part draws from its reads.
let latest = 0;
/// What each read gave last, and the refresh that read it: a read that fails gives what it gave
/// before, and an older refresh finishing late never replaces a newer one's answer.
const got = new Map<string, { by: number; value: unknown }>();
async function read<T>(key: string, by: number, ask: () => Promise<T>): Promise<T | undefined> {
  try {
    const value = await ask();
    const had = got.get(key);
    if (!had || had.by <= by) got.set(key, { by, value });
  } catch {
    // Keeps what it last gave; the next refresh tries again.
  }
  return got.get(key)?.value as T | undefined;
}
/// The refresh each part was last drawn by: one from an older refresh is left alone.
const drawnBy = new Map<string, number>();
function mayDraw(part: string, by: number): boolean {
  if ((drawnBy.get(part) ?? 0) > by) return false;
  drawnBy.set(part, by);
  return true;
}

/// One refresh's reads, each started once and shared by the parts that need it.
type Reads = {
  by: number;
  now: number;
  tasks: Promise<Task[] | undefined>;
  running: Promise<FocusSession | null | undefined>;
};

// ---------- what Home does ----------

/// Says why something pressed didn't happen; the app's own words are set as text.
function say(text: string) {
  const status = $("#home-status");
  if (status.textContent !== text) status.textContent = text;
}
const why = (e: unknown): string => (e instanceof Error ? e.message : typeof e === "string" ? e : "Something went wrong.");

/// Runs `run`, saying `failed` and why if it fails, then reads the page again if `redraw`.
async function act(run: () => Promise<unknown>, failed: string, redraw = true): Promise<void> {
  say("");
  try {
    await run();
  } catch (e) {
    say(`${failed}. ${why(e)}`);
    return;
  }
  if (redraw) await refresh();
}

/// Tasks being ticked, so a second press waits for the first.
const ticking = new Set<string>();

/// Ticks a task off, then puts the keyboard on the next task's tick, or on the day when none is.
async function tick(id: string): Promise<void> {
  if (ticking.has(id)) return;
  ticking.add(id);
  const key = `tick:${id}`;
  const ticks = () => [...document.querySelectorAll<HTMLElement>("#home-day .home-tick, #home-side .home-tick")];
  const before = ticks().map((t) => t.dataset.key ?? "");
  const after = before.slice(before.indexOf(key) + 1).filter((k) => k !== key);
  say("");
  try {
    await api.setTaskDone(id, true);
  } catch (e) {
    say(`Couldn't mark it done. ${why(e)}`);
    ticking.delete(id);
    return;
  }
  await refresh();
  ticking.delete(id);
  // Only while the keyboard is still on Home's day, not somewhere it went meanwhile.
  const on = document.activeElement;
  if (on && on !== document.body && !$("#home-day").contains(on) && !$("#home-side").contains(on)) return;
  const now = ticks();
  const next = after.map((k) => now.find((t) => t.dataset.key === k)).find(Boolean);
  if (next) next.focus();
  else $("#home-day").focus({ preventScroll: true });
}

const actions: HomeActions = {
  done: (id) => void tick(id),
  open: (id) => void act(() => api.openLedger(`task:${id}`), "Couldn't open Ledger", false),
  focus: (id) => void act(() => api.startFocus(savedTimerMinutes(), undefined, id), "Couldn't start focus"),
  join: (m: CalendarEvent) => void act(() => api.joinMeeting(m.startMs, m.title), `Couldn't join ${m.title}`, false),
  startMode: (name) => void act(() => api.runFocusMode(name), `Couldn't start ${name}`),
  add: () => void act(() => api.openLedger("add"), "Couldn't open Ledger", false),
  plan: () => void act(() => api.openLedger("plan"), "Couldn't open Ledger", false),
  openLedger: () => void act(() => api.openLedger(), "Couldn't open Ledger", false),
  openChrono: () => void act(() => api.openChrono(), "Couldn't open Chrono", false),
  resume: () => void act(() => api.resumeTracking(), "Couldn't resume tracking"),
};

// ---------- drawing ----------

/// Where the keyboard was put on opening Home, until the day has drawn.
let startedOn: HTMLElement | null = null;
/// The day's mode as last drawn: after the working day, the large dial takes the small one's place.
let dayMode: "day" | "quiet" | "after" | null = null;
/// Today's totals and whether Chrono is tracking, as last read, for either dial.
let dialShows: { total: DayTotal | null; tracking: boolean } | null = null;

/// The greeting for this hour, for a day that can't be read.
function drawGreeting() {
  const g = greeting(new Date().getHours());
  $("#dash-title").replaceChildren(`${g.lead} `, h("em", {}, g.aside));
}

/// The title says how the day stands.
async function drawTitle(r: Reads) {
  const tasks = await r.tasks;
  if (!tasks) {
    // Never read yet: a title still blank gets the greeting.
    if (current === "home" && !homeTitle) drawGreeting();
    return;
  }
  if (!mayDraw("title", r.by)) return;
  const due = tasks.filter((t) => t.group === "overdue" || t.group === "today");
  homeTitle = due.length && due.every((t) => t.group === "overdue") ? overdueTitle(due.length) : dayTitle(due.length);
  if (current === "home" && $("#dash-title").textContent !== homeTitle) $("#dash-title").textContent = homeTitle;
}

/// Names the focus session running now above the day, with a way to end it; nothing at all when
/// none is.
async function drawFocus(r: Reads) {
  const strip = $("#focus-strip");
  const [session, tasks] = await Promise.all([r.running, r.tasks]);
  // Never read: what's shown stays; the next refresh tries again.
  if (session === undefined || !mayDraw("focus", r.by)) return;
  strip.hidden = !session;
  if (!session) {
    // Said once that it ended, and not on every refresh after.
    if (focusKey !== "") $("#focus-said").textContent = "Focus session ended.";
    focusKey = "";
    return;
  }
  const what = tasks?.find((t) => t.id === session.task)?.title ?? session.label;
  const left = session.plannedMs - ((session.pausedAt ?? Date.now()) - session.startMs - session.pausedMs);
  const state = session.pausedAt ? " · paused" : session.plannedMs > 0 ? ` · ${Math.max(1, Math.ceil(left / 60_000))} min left` : "";
  const text = `Focusing${what ? ` on ${what}` : ""}${state}`;
  if ($("#focus-text").textContent !== text) $("#focus-text").textContent = text;
  // Heard when it starts or pauses or resumes, not as the time left changes.
  const key = `${what ?? ""}|${session.pausedAt ? "paused" : "running"}`;
  if (key !== focusKey) $("#focus-said").textContent = `${session.pausedAt ? "Focus session paused" : "Focusing"}${what ? ` on ${what}` : ""}.`;
  focusKey = key;
}

/// What the focus strip last said aloud, so only a change is said again.
let focusKey = "";

/// The next reminder still to come today, if any.
function nextReminder(tasks: Task[], now: number): string {
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  const next = tasks
    .filter((t) => t.group !== "done" && t.doneMs === null && t.remindMs !== null && t.remindMs > now && t.remindMs <= end.getTime())
    .sort((a, b) => a.remindMs! - b.remindMs!)[0];
  return next ? `Next reminder at ${clockName(next.remindMs!)}: ${next.title}` : "";
}

/// The day: the timeline and what goes beside it, from the tasks, today's meetings, Ledger's
/// working day, the focus modes and a usual day's focus.
async function drawToday(r: Reads) {
  const start = new Date(r.now);
  start.setHours(0, 0, 0, 0);
  const from = start.getTime();
  const to = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
  const [tasks, session, events, settings, modes, usual] = await Promise.all([
    r.tasks,
    r.running,
    // Read for today only, so yesterday's meetings never stand in for today's.
    read<CalendarEvent[]>(`events:${from}`, r.by, () => api.calendarEvents(from, to)),
    read<LedgerSettings>("ledger", r.by, () => api.ledgerSettings()),
    read<FocusMode[]>("modes", r.by, () => api.focusModes()),
    read<number | null>("usual", r.by, () => api.focusUsual()),
  ]);
  // Only the first refresh after opening Home may move the keyboard, never a later one.
  const opened = startedOn;
  startedOn = null;
  // The tasks never read: the day can't be drawn yet.
  if (!tasks || !mayDraw("day", r.by)) return;
  const hours = settings ? dayHours(settings.dayFrom, settings.dayTo) : USUAL_DAY;
  const plan = planHome(tasks, events ?? [], r.now, hours);
  drawDay(
    $("#home-day"),
    $("#home-side"),
    {
      plan,
      modes: modes ?? [],
      running: !!session,
      now: r.now,
      reminder: nextReminder(tasks, r.now),
      usualMs: usual ?? null,
      doneToday: tasks.filter((t) => t.doneMs !== null && t.doneMs >= from),
    },
    actions,
  );
  dayMode = plan.mode;
  drawDials();
  // Opened on Home with the keyboard on the first app: Start with's button comes before it.
  if (opened && document.activeElement === opened) document.querySelector<HTMLElement>("#home-side .home-start .home-go")?.focus({ preventScroll: true });
}

/// Chrono's dial: small beside the title, or after the working day large in the day's place.
function drawDials() {
  const small = $("#home-dial");
  const after = dayMode === "after";
  const large = document.querySelector<HTMLElement>("#home-after-dial");
  const hide = current !== "home" || after;
  // The large dial is drawn before the small one steps aside, so the keyboard has it to go to.
  if (dialShows) {
    if (!after) drawDial(small, dialShows.total, dialShows.tracking, false, actions);
    if (after && large) drawDial(large, dialShows.total, dialShows.tracking, true, actions);
  }
  if (small.hidden !== hide) {
    // The keyboard on the small dial as it steps aside goes to the large one.
    const had = small.contains(document.activeElement);
    small.hidden = hide;
    if (had && hide && large) large.querySelector<HTMLElement>(".home-dial-open")?.focus({ preventScroll: true });
  }
}

/// Today's time on screen and whether Chrono is tracking. Only today's totals: the full day
/// summary (timeline, apps, sites) is far more work to build every 30 seconds.
async function drawChrono(r: Reads) {
  const [status, totals] = await Promise.all([read<Status>("status", r.by, () => api.status()), read<DayTotal[]>("totals", r.by, () => api.dayTotals(today(), today()))]);
  if (!status || !totals || !mayDraw("dial", r.by)) return;
  dialShows = { total: totals[0] ?? null, tracking: status.tracking };
  drawDials();
}

/// The keys that open the palette and the ring, beside their names.
async function drawKeys(r: Reads) {
  await Promise.all(
    APPS.filter((app) => app.keys).map(async (app) => {
      const shortcut = await read<string>(`keys:${app.id}`, r.by, app.keys!);
      if (!shortcut || !mayDraw(`keys:${app.id}`, r.by)) return;
      const keys = $(`[data-keys="${app.id}"]`);
      if (keys.dataset.shortcut === shortcut) return;
      keys.dataset.shortcut = shortcut;
      keys.replaceChildren(...shortcutKeys(shortcut));
      $(`.app-link[data-app="${app.id}"]`).setAttribute("aria-keyshortcuts", shortcut);
    }),
  );
}

/// The date and time, under the title.
function drawDate(now: number) {
  const text = `${new Date(now).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })} · ${clockName(now)}`;
  if ($("#dash-date").textContent !== text) $("#dash-date").textContent = text;
}

/// Reads everything Home shows again; each part draws as soon as what it needs is read, and one
/// that can't be read keeps what it showed.
async function refresh(): Promise<void> {
  const by = ++latest;
  const now = Date.now();
  drawDate(now);
  const r: Reads = {
    by,
    now,
    tasks: read<Task[]>("tasks", by, () => api.tasks()),
    running: read<FocusSession | null>("focus", by, () => api.focus()),
  };
  await Promise.all([drawTitle(r), drawFocus(r), drawToday(r), drawChrono(r), drawKeys(r)]);
}

type Tab = "home" | "settings";
let current: Tab | null = null;
let settingsWired = false;

/// The app bar: a link for each app with its drawing, and the keys of those opened by keys.
function drawApps() {
  $("#app-bar").replaceChildren(
    h(
      "ul",
      { class: "app-bar-list" },
      ...APPS.map((app) => {
        const mark = h("span", { class: "app-mark", "aria-hidden": "true" });
        mark.innerHTML = logo(app.logo, 28);
        const open = h("button", { type: "button", class: "app-link", "data-app": app.id }, mark, h("span", {}, app.name));
        open.addEventListener("click", () => void act(() => app.open(), `Couldn't open ${app.name}`, false));
        return h("li", { class: "app-item" }, open, ...(app.keys ? [h("span", { class: "shortcut-keys app-keys", "data-keys": app.id })] : []));
      }),
    ),
  );
}

function drawAppSettings() {
  $("#app-settings").replaceChildren(
    // Only apps whose settings are on their own screen: the palette's and the ring's are sections
    // of this page, under Palette and ring, and a row only pointing down the page repeats them.
    ...APPS.filter((app) => app.settings && "open" in app.settings).map((app) => {
      const s = app.settings!;
      // Said as where it takes you: into the app.
      const go = h("button", { class: "link-btn", "data-settings": app.id, "aria-label": `Open ${app.name}'s settings` }, `Open in ${app.name}`);
      go.addEventListener("click", () => "open" in s && s.open());
      // What "Find a setting" turns up inside the app, each opening the app on it; shown only
      // while it matches what's typed (kairo-settings' find).
      const finds = h(
        "ul",
        { class: "app-finds", "aria-label": `Found in ${app.name}`, hidden: "" },
        ...("finds" in s && s.finds ? s.finds : []).map((f) => {
          const open = h("button", { class: "link-btn" }, f.name);
          open.addEventListener("click", f.open);
          return h("li", { "data-finds": `${f.name} ${f.words}`.toLowerCase(), hidden: "" }, open);
        }),
      );
      return h("li", {}, h("div", {}, h("strong", {}, app.name), h("p", { class: "muted" }, s.covers), finds), go);
    }),
  );
}

/// Resolves once the tab has what it shows.
async function showTab(tab: Tab): Promise<void> {
  if (tab === current) return;
  current = tab;
  // Tabs: the one shown is selected and the Tab stop; the arrows reach the other.
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-tab]")) {
    b.setAttribute("aria-selected", String(b.dataset.tab === tab));
    b.tabIndex = b.dataset.tab === tab ? 0 : -1;
  }
  // Settings keeps the page's narrower column; Home takes the wide one.
  $(".dash").classList.toggle("on-settings", tab === "settings");
  $("#tab-home").hidden = tab !== "home";
  $("#tab-settings").hidden = tab !== "settings";
  $("#dash-date").hidden = tab !== "home";
  $("#home-dial").hidden = tab !== "home" || dayMode === "after";
  $("#settings-version").hidden = tab !== "settings";
  $("#dash-title").textContent = tab === "home" ? homeTitle : "Settings";
  // The keyboard starts on the tab's first control, not nowhere.
  const into = tab === "home" ? document.querySelector<HTMLElement>(".app-link") : document.querySelector<HTMLElement>("#settings-find");
  if (into && (!document.activeElement || document.activeElement === document.body)) {
    into.focus({ preventScroll: true });
    // Start with's button takes it once drawn, if the keyboard is still here.
    if (tab === "home") startedOn = into;
  }
  if (tab === "home") {
    cancelShortcutRecording();
    void refresh();
  } else {
    if (!settingsWired) {
      wireKairoSettings();
      settingsWired = true;
    }
    // Read again each time, since Chrono's window can change some of these too.
    await loadKairoSettings().catch(() => {});
  }
}

/// Shows the tab whoever opened the window asked for; with no ask, the current tab stays (Home
/// the first time). An ask of `settings#id` also lands on that control once the tab is filled.
async function followTab() {
  let asked: string | null = null;
  try {
    asked = await api.takeDashboardTab();
  } catch {
    // Nothing asked.
  }
  const [tab, control] = (asked ?? "").split("#");
  await showTab(tab === "settings" ? "settings" : tab === "home" ? "home" : (current ?? "home"));
  if (control && tab === "settings") jumpTo(control);
}

followTheme();
useDropdowns();
drawDate(Date.now());
drawApps();
drawAppSettings();
// Focus rings stay out of the way until a key is pressed: the keyboard starts on Home's first
// control, which no one reached by keyboard yet, and a ring there reads as a stray highlight.
document.addEventListener("keydown", () => document.body.classList.add("keys"), { capture: true, once: true });
$("#focus-stop").addEventListener("click", async () => {
  say("");
  let r: Awaited<ReturnType<typeof api.controlFocus>>;
  try {
    r = await api.controlFocus("stop");
  } catch (e) {
    say(`Couldn't stop the session. ${why(e)}`);
    return;
  }
  // Strict mode holds an early end back a little while: say until when, on the status line, so
  // it is heard and the next refresh of the strip leaves it be.
  if (r?.waitUntil) say(`Strict mode: you can end this at ${clockName(r.waitUntil)}`);
  else void refresh();
});
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-tab]")) b.addEventListener("click", () => showTab(b.dataset.tab as Tab));
/// Shows a tab from the keyboard, the keyboard on its tab.
const goTab = (tab: Tab) => {
  void showTab(tab);
  document.querySelector<HTMLElement>(`[data-tab="${tab}"]`)?.focus();
};
// The tabs: the arrows move along them, as tabs do.
$(".dash-tabs").addEventListener("keydown", (e) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  goTab(e.key === "ArrowLeft" || e.key === "Home" ? "home" : "settings");
});
// Ctrl+1 Home, Ctrl+2 or Ctrl+, Settings, as Ledger's views and most apps' settings.
document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
  const tab = ({ "1": "home", "2": "settings", ",": "settings" } as Record<string, Tab>)[e.key];
  if (!tab) return;
  e.preventDefault();
  goTab(tab);
});
followTab();
listen("kairo:dashboard", () => followTab());

// Home stays current while the window is open.
setInterval(() => current === "home" && !document.hidden && refresh(), 30_000);
document.addEventListener("visibilitychange", () => current === "home" && !document.hidden && refresh());
