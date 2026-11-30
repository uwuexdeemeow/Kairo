import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "./api";
import { dashboardBody as markup } from "./test-dashboard";

const api = vi.hoisted(() => ({
  status: vi.fn(),
  dayTotals: vi.fn(),
  day: vi.fn(),
  paletteSettings: vi.fn(),
  clipboardHistory: vi.fn(),
  setClipboardHistory: vi.fn(),
  takeDashboardTab: vi.fn(),
  openChrono: vi.fn(async () => {}),
  openPalette: vi.fn(async () => {}),
  openLedger: vi.fn(async () => {}),
  openRing: vi.fn(async () => {}),
  resumeTracking: vi.fn(async () => {}),
  setTaskDone: vi.fn(async () => []),
  ringSettings: vi.fn(),
  tasks: vi.fn(),
  focus: vi.fn(),
  focusUsual: vi.fn(),
  controlFocus: vi.fn(),
  startFocus: vi.fn(async () => ({})),
  calendarEvents: vi.fn(),
  ledgerSettings: vi.fn(),
  focusModes: vi.fn(),
  joinMeeting: vi.fn(async () => {}),
  runFocusMode: vi.fn(async () => {}),
  appearance: vi.fn(),
  setAppearance: vi.fn(),
  setPaletteShortcut: vi.fn(),
  recordingShortcut: vi.fn(async () => {}),
  version: vi.fn(),
  sync: vi.fn(),
  autostart: vi.fn(),
}));
const events = vi.hoisted(() => new Map<string, ((e: { payload: unknown }) => void)[]>());
vi.mock("./api", () => ({ api }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, fn: (e: { payload: unknown }) => void) => {
    events.set(name, [...(events.get(name) ?? []), fn]);
    return () => {};
  },
}));
// The dropdowns have tests of their own, and hook the page's setters once for good.
vi.mock("./dropdown", () => ({ useDropdowns: () => {}, shownControl: (el: HTMLElement) => el }));

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const emit = (name: string) => events.get(name)?.forEach((fn) => fn({ payload: null }));
const onTab = () => ($("#tab-settings").hidden ? "home" : "settings");
const names = (sel: string) => [...document.querySelectorAll(`${sel} .home-name`)].map((n) => n.textContent);
/// Leaves Home and comes back, which reads everything again.
const again = () => {
  $<HTMLButtonElement>('[data-tab="settings"]').click();
  $<HTMLButtonElement>('[data-tab="home"]').click();
};

/// Thursday 5 November 2026, 10:00: the working day (9 to 6) under way.
const NOW = new Date(2026, 10, 5, 10, 0).getTime();
const at = (h: number, m = 0) => new Date(2026, 10, 5, h, m).getTime();

function task(o: Partial<Task>): Task {
  return {
    id: "a",
    title: "Essay",
    createdMs: 0,
    doneMs: null,
    position: 0,
    focusedMs: 0,
    dueDay: "2026-11-05",
    priority: 1,
    remindMs: null,
    reminded: "",
    note: null,
    steps: [],
    repeat: null,
    tags: [],
    project: null,
    remindWhen: null,
    estimateMin: null,
    moved: 0,
    group: "today",
    ...o,
  };
}

/// Opens the dashboard as its window does, asked for `tab` (or nothing).
async function open(tab: string | null = null) {
  api.takeDashboardTab.mockResolvedValueOnce(tab);
  await import("./dashboard");
  await vi.waitFor(() => expect(api.takeDashboardTab).toHaveBeenCalled());
}

beforeEach(() => {
  vi.resetModules();
  events.clear();
  for (const fn of Object.values(api)) fn.mockReset();
  api.status.mockResolvedValue({ tracking: true });
  api.dayTotals.mockResolvedValue([{ date: "2026-11-05", activeMs: 125 * 60_000, productiveMs: 50 * 60_000, distractingMs: 0 }]);
  api.paletteSettings.mockResolvedValue({ shortcut: "Alt+Space", suggestions: true, overFullscreen: false });
  api.clipboardHistory.mockResolvedValue(true);
  api.takeDashboardTab.mockResolvedValue(null);
  api.appearance.mockResolvedValue("dark");
  api.version.mockResolvedValue("1.19.3");
  api.sync.mockResolvedValue({ folder: null, name: "Tower", computers: [], shown: "all" });
  api.autostart.mockResolvedValue({ enabled: false, available: true });
  api.tasks.mockResolvedValue([task({ id: "a", title: "Essay" }), task({ id: "b", title: "Bank", group: "overdue", dueDay: "2026-11-04" })]);
  api.focus.mockResolvedValue(null);
  api.focusUsual.mockResolvedValue(null);
  api.calendarEvents.mockResolvedValue([]);
  api.ledgerSettings.mockResolvedValue({ dayFrom: "09:00", dayTo: "18:00" });
  api.focusModes.mockResolvedValue([]);
  api.ringSettings.mockResolvedValue({ shortcut: "Alt+Q", items: ["chrono", "ledger", "notes", "week"], all: [], focusMinutes: 25 });
  for (const fn of [api.openChrono, api.openPalette, api.openLedger, api.openRing, api.resumeTracking, api.joinMeeting, api.runFocusMode]) fn.mockResolvedValue(undefined);
  api.setTaskDone.mockResolvedValue([]);
  api.startFocus.mockResolvedValue({});
  document.body.innerHTML = markup;
});

describe("Home", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("names the four apps with their keys and opens them", async () => {
    await open();
    const bar = $("#app-bar");
    expect(bar.tagName).toBe("NAV");
    expect(bar.getAttribute("aria-label")).toBe("Apps");
    expect([...bar.querySelectorAll(".app-link")].map((b) => b.textContent)).toEqual(["Chrono", "Ledger", "Command palette", "App ring"]);
    // Each with its drawing, the ring's Kairo's own.
    expect([...bar.querySelectorAll(".app-link svg")].map((s) => s.getAttribute("class"))).toEqual(["logo logo-chrono", "logo logo-ledger", "logo logo-palette", "logo logo-kairo"]);
    await vi.waitFor(() => expect([...bar.querySelectorAll('[data-keys="palette"] kbd')].map((k) => k.textContent)).toEqual(["Alt", "Space"]));
    await vi.waitFor(() => expect([...bar.querySelectorAll('[data-keys="ring"] kbd')].map((k) => k.textContent)).toEqual(["Alt", "Q"]));
    expect($('.app-link[data-app="palette"]').getAttribute("aria-keyshortcuts")).toBe("Alt+Space");
    const press = (id: string) => $<HTMLButtonElement>(`.app-link[data-app="${id}"]`).click();
    press("chrono");
    expect(api.openChrono).toHaveBeenCalledWith();
    press("ledger");
    expect(api.openLedger).toHaveBeenCalledWith();
    press("palette");
    expect(api.openPalette).toHaveBeenCalled();
    press("ring");
    expect(api.openRing).toHaveBeenCalled();
    // The old chips, hints and Today list are gone.
    expect(document.querySelector("#app-tiles, #dash-hint, #today, #plan-day")).toBeNull();
  });

  it("puts the date and time under the title, and Chrono's dial beside it", async () => {
    await open();
    const head = $("#dash-title").parentElement!;
    expect($("#dash-title").nextElementSibling).toBe($("#dash-date"));
    expect($("#dash-date").textContent).toContain("Thursday");
    expect($("#dash-date").textContent).toContain(new Date(NOW).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
    expect(head.contains($("#home-dial")) || head.parentElement!.contains($("#home-dial"))).toBe(true);
    await vi.waitFor(() => expect($("#home-dial").textContent).toContain("2h 05m today"));
    // Only today's totals, not the whole day summary.
    expect(api.dayTotals).toHaveBeenCalledWith("2026-11-05", "2026-11-05");
    expect(api.day).not.toHaveBeenCalled();
    $<HTMLButtonElement>("#home-dial .home-dial-open").click();
    expect(api.openChrono).toHaveBeenCalledWith();
    // Home only.
    $<HTMLButtonElement>('[data-tab="settings"]').click();
    expect($("#home-dial").hidden).toBe(true);
    // Settings keeps the page's narrower column; Home has the wide one.
    expect($(".dash").classList.contains("on-settings")).toBe(true);
    $<HTMLButtonElement>('[data-tab="home"]').click();
    expect($(".dash").classList.contains("on-settings")).toBe(false);
  });

  it("says when tracking is paused, with Resume", async () => {
    api.status.mockResolvedValue({ tracking: false });
    await open();
    await vi.waitFor(() => expect($("#home-dial").textContent).toContain("Paused"));
    api.status.mockResolvedValue({ tracking: true });
    $<HTMLButtonElement>("#home-dial .home-resume").click();
    expect(api.resumeTracking).toHaveBeenCalled();
    await vi.waitFor(() => expect($("#home-dial").textContent).toContain("2h 05m today"));
  });

  it("shows today's timeline and starts focus on the first task", async () => {
    api.tasks.mockResolvedValue([task({ id: "a", title: "Essay", estimateMin: 30 }), task({ id: "c", title: "Later", group: "upcoming", dueDay: "2026-11-09", estimateMin: 30 })]);
    api.calendarEvents.mockResolvedValue([{ startMs: at(11), endMs: at(11, 30), title: "Standup" }]);
    await open();
    await vi.waitFor(() => expect(names("#home-day")).toEqual(["Essay", "Standup"]));
    expect(api.calendarEvents).toHaveBeenCalledWith(at(0), new Date(2026, 10, 6).getTime());
    // Start with names it, and the keyboard starts on its button.
    expect(names("#home-side .home-start")).toEqual(["Essay"]);
    const go = $<HTMLButtonElement>("#home-side .home-start .home-go");
    expect(document.activeElement).toBe(go);
    go.click();
    await vi.waitFor(() => expect(api.startFocus).toHaveBeenCalledWith(25, undefined, "a"));
  });

  it("keeps the keyboard on the dial when the day turns to after hours", async () => {
    vi.setSystemTime(at(15, 50));
    api.ledgerSettings.mockResolvedValue({ dayFrom: "08:00", dayTo: "16:00" });
    await open();
    await vi.waitFor(() => expect($("#home-dial").textContent).toContain("2h 05m today"));
    await vi.waitFor(() => expect(document.querySelector("#home-day .home-day")).not.toBeNull());
    $<HTMLButtonElement>("#home-dial .home-dial-open").focus();
    vi.setSystemTime(at(16, 5));
    again();
    await vi.waitFor(() => expect($("#home-dial").hidden).toBe(true));
    // On the very refresh that made the large dial's place, the keyboard is on the large dial.
    expect(document.activeElement).toBe($("#home-after-dial .home-dial-open"));
  });

  it("passes Ledger's working day through", async () => {
    vi.setSystemTime(at(16, 30));
    api.ledgerSettings.mockResolvedValue({ dayFrom: "08:00", dayTo: "16:00" });
    await open();
    // The day ended at four: what was done, in place of the timeline.
    await vi.waitFor(() => expect($("#home-day").textContent).toContain("Done today"));
    expect(document.querySelector("#home-day .home-day")).toBeNull();
    // The large dial, drawn in the place left for it; the small one steps aside.
    await vi.waitFor(() => expect($("#home-after-dial").classList.contains("large")).toBe(true));
    expect($("#home-after-dial").textContent).toContain("2h 05m today");
    expect($("#home-dial").hidden).toBe(true);
  });

  it("runs a mode and says why when refused", async () => {
    api.focusModes.mockResolvedValue([{ name: "Deep", minutes: 50, list: null, layout: "Desk", apps: [] }]);
    api.runFocusMode.mockRejectedValue("Strict mode is on: end the current session first.");
    await open();
    await vi.waitFor(() => expect(names("#home-side .home-modes")).toEqual(["Deep"]));
    $<HTMLButtonElement>(".home-mode-start").click();
    expect(api.runFocusMode).toHaveBeenCalledWith("Deep");
    const status = $("#home-status");
    expect(status.getAttribute("role")).toBe("status");
    await vi.waitFor(() => expect(status.textContent).toContain("Strict mode is on: end the current session first."));
    expect(status.textContent).toContain("Deep");
  });

  it("says why a focus or join fails, as text", async () => {
    api.tasks.mockResolvedValue([task({ id: "a", title: "Essay", estimateMin: 30 })]);
    api.calendarEvents.mockResolvedValue([{ startMs: at(11), endMs: at(11, 30), title: "Standup", joinable: true }]);
    api.startFocus.mockRejectedValue("<b>Busy</b>");
    await open();
    await vi.waitFor(() => expect(document.querySelector(".home-go")).not.toBeNull());
    $<HTMLButtonElement>(".home-go").click();
    await vi.waitFor(() => expect($("#home-status").textContent).toContain("<b>Busy</b>"));
    expect($("#home-status").querySelector("b")).toBeNull();
    api.joinMeeting.mockRejectedValue(new Error("No call link"));
    $<HTMLButtonElement>(".home-join").click();
    await vi.waitFor(() => expect($("#home-status").textContent).toContain("No call link"));
  });

  it("joins a meeting by its start and title", async () => {
    api.calendarEvents.mockResolvedValue([{ startMs: at(11), endMs: at(11, 30), title: "Standup", joinable: true }]);
    await open();
    await vi.waitFor(() => expect(document.querySelector("#home-day .home-join")).not.toBeNull());
    $<HTMLButtonElement>("#home-day .home-join").click();
    expect(api.joinMeeting).toHaveBeenCalledWith(at(11), "Standup");
  });

  it("ticks a task off and moves on to the next task's tick", async () => {
    api.tasks.mockResolvedValue([task({ id: "a", title: "Essay", estimateMin: 30 }), task({ id: "b", title: "Bank", estimateMin: 30 })]);
    await open();
    await vi.waitFor(() => expect(names("#home-day")).toEqual(["Essay", "Bank"]));
    api.tasks.mockResolvedValue([task({ id: "a", title: "Essay", estimateMin: 30, doneMs: at(9), group: "done" }), task({ id: "b", title: "Bank", estimateMin: 30 })]);
    const tick = $<HTMLButtonElement>('#home-day [data-key="tick:a"]');
    tick.focus();
    tick.click();
    expect(api.setTaskDone).toHaveBeenCalledWith("a", true);
    await vi.waitFor(() => expect(names("#home-day")).toEqual(["Bank"]));
    await vi.waitFor(() => expect(document.activeElement).toBe($('#home-day [data-key="tick:b"]')));
    // The last one ticked: the keyboard goes to the day.
    api.tasks.mockResolvedValue([]);
    $<HTMLButtonElement>('#home-day [data-key="tick:b"]').click();
    await vi.waitFor(() => expect(document.activeElement).toBe($("#home-day")));
  });

  it("says when nothing is due, with a way to add something", async () => {
    api.tasks.mockResolvedValue([]);
    await open();
    await vi.waitFor(() => expect($("#dash-title").textContent).toBe("Nothing due today."));
    // Nothing to start with: the keyboard stays on the first app.
    expect(document.activeElement).toBe($('.app-link[data-app="chrono"]'));
    $<HTMLButtonElement>("#home-side .home-add").click();
    expect(api.openLedger).toHaveBeenCalledWith("add");
  });

  it("names the next reminder still to come today, and opens the plan", async () => {
    api.tasks.mockResolvedValue([task({ id: "a", title: "Essay" }), task({ id: "c", title: "Call", group: "upcoming", dueDay: null, remindMs: at(15) })]);
    await open();
    await vi.waitFor(() => expect($("#home-side").textContent).toContain(`Next reminder at ${new Date(at(15)).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}: Call`));
    $<HTMLButtonElement>("#home-side .home-plan").click();
    expect(api.openLedger).toHaveBeenCalledWith("plan");
  });

  it("a part that can't be read keeps the rest", async () => {
    api.tasks.mockResolvedValue([task({ id: "a", title: "Essay", estimateMin: 30 })]);
    api.calendarEvents.mockRejectedValue("calendar offline");
    api.dayTotals.mockRejectedValue("database busy");
    api.ringSettings.mockRejectedValue("busy");
    api.focusModes.mockResolvedValue([{ name: "Deep", minutes: 50, list: null, layout: null, apps: [] }]);
    await open();
    // No calendar: the timeline has no meetings, but the tasks are there.
    await vi.waitFor(() => expect(names("#home-day")).toEqual(["Essay"]));
    expect(names("#home-side .home-modes")).toEqual(["Deep"]);
    await vi.waitFor(() => expect([...document.querySelectorAll('[data-keys="palette"] kbd')].length).toBe(2));
    // A part read once and then not keeps what it showed.
    api.focusModes.mockRejectedValue("busy");
    api.tasks.mockRejectedValue("busy");
    again();
    await vi.waitFor(() => expect(api.focusModes).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(names("#home-side .home-modes")).toEqual(["Deep"]);
    expect(names("#home-day")).toEqual(["Essay"]);
    expect($("#dash-title").textContent).toBe("One thing left today.");
  });

  it("an older refresh finishing late changes nothing", async () => {
    let first!: (tasks: Task[]) => void;
    api.tasks.mockImplementationOnce(() => new Promise<Task[]>((done) => (first = done)));
    api.tasks.mockResolvedValueOnce([task({ id: "n", title: "Newer", estimateMin: 30 })]);
    await open();
    await vi.waitFor(() => expect(api.tasks).toHaveBeenCalledTimes(1));
    again();
    await vi.waitFor(() => expect(names("#home-day")).toEqual(["Newer"]));
    const drawn = $("#home-day").innerHTML;
    first([task({ id: "o", title: "Older", estimateMin: 30 }), task({ id: "p", title: "Also older" })]);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect($("#home-day").innerHTML).toBe(drawn);
    expect($("#dash-title").textContent).toBe("One thing left today.");
  });

  it("keeps the keyboard where it was over a refresh", async () => {
    api.tasks.mockResolvedValue([task({ id: "a", title: "Essay", estimateMin: 30 }), task({ id: "b", title: "Bank", estimateMin: 30 })]);
    await open();
    await vi.waitFor(() => expect(names("#home-day")).toEqual(["Essay", "Bank"]));
    const focus = $<HTMLButtonElement>('#home-day [data-key="focus:b"]');
    focus.focus();
    api.tasks.mockResolvedValue([task({ id: "b", title: "Bank", estimateMin: 30 }), task({ id: "a", title: "Essay", estimateMin: 30 })]);
    again();
    await vi.waitFor(() => expect(names("#home-day")).toEqual(["Bank", "Essay"]));
    expect((document.activeElement as HTMLElement).dataset.key).toBe("focus:b");
  });
});

describe("the title and the focus strip", () => {
  it("says in the title how the day stands", async () => {
    const { dayTitle, overdueTitle } = await import("./dashboard");
    expect([0, 1, 2, 10, 11].map((n) => dayTitle(n))).toEqual(["Nothing due today.", "One thing left today.", "Two things left today.", "Ten things left today.", "11 things left today."]);
    // All of it late is not "left today".
    expect([1, 2, 11].map((n) => overdueTitle(n))).toEqual(["One thing overdue.", "Two things overdue.", "11 things overdue."]);
    api.tasks.mockResolvedValue([task({ id: "b", title: "Bank", group: "overdue" }), task({ id: "a", title: "Essay" })]);
    await open();
    await vi.waitFor(() => expect($("#dash-title").textContent).toBe("Two things left today."));
  });

  it("falls back to the greeting when the day can't be read", async () => {
    api.tasks.mockRejectedValue("database busy");
    await open();
    await vi.waitFor(() => expect($("#dash-title").textContent).toMatch(/^(Good (morning|afternoon|evening),|Still up\?) /));
  });

  it("shows the focus session running, with a way to end it, and none when there isn't", async () => {
    api.tasks.mockResolvedValue([task({ id: "a", title: "Essay" })]);
    await open();
    await vi.waitFor(() => expect(document.querySelector("#home-side .home-focus")).not.toBeNull());
    expect($("#focus-strip").hidden).toBe(true);

    api.focus.mockResolvedValue({ startMs: Date.now() - 10 * 60_000, plannedMs: 25 * 60_000, pausedMs: 0, pausedAt: null, label: null, task: "a" });
    api.controlFocus.mockResolvedValue({ session: null, waitUntil: null });
    again();
    await vi.waitFor(() => expect($("#focus-strip").hidden).toBe(false));
    expect($("#focus-text").textContent).toBe("Focusing on Essay · 15 min left");
    // One session at a time: no Focus on the tasks meanwhile.
    await vi.waitFor(() => expect(document.querySelector("#home-side .home-focus")).toBeNull());

    api.focus.mockResolvedValue(null);
    $<HTMLButtonElement>("#focus-stop").click();
    expect(api.controlFocus).toHaveBeenCalledWith("stop");
    await vi.waitFor(() => expect($("#focus-strip").hidden).toBe(true));
  });

  it("says through the status line why Stop didn't end the session", async () => {
    api.tasks.mockResolvedValue([task({ id: "a", title: "Essay" })]);
    api.focus.mockResolvedValue({ startMs: Date.now() - 10 * 60_000, plannedMs: 25 * 60_000, pausedMs: 0, pausedAt: null, label: null, task: "a" });
    await open();
    await vi.waitFor(() => expect($("#focus-strip").hidden).toBe(false));
    const status = $("#home-status");
    expect(status.getAttribute("role")).toBe("status");

    // Strict mode: until when, said aloud, and kept over the next refresh.
    const ready = Date.now() + 30_000;
    api.controlFocus.mockResolvedValue({ session: null, waitUntil: ready });
    $<HTMLButtonElement>("#focus-stop").click();
    const wait = `Strict mode: you can end this at ${new Date(ready).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
    await vi.waitFor(() => expect(status.textContent).toBe(wait));
    again();
    await vi.waitFor(() => expect($("#focus-text").textContent).toBe("Focusing on Essay · 15 min left"));
    expect(status.textContent).toBe(wait);

    // A failure says why.
    api.controlFocus.mockRejectedValue("The database is busy.");
    $<HTMLButtonElement>("#focus-stop").click();
    await vi.waitFor(() => expect(status.textContent).toBe("Couldn't stop the session. The database is busy."));
  });
});

describe("App settings", () => {
  const rows = () => [...document.querySelectorAll("#app-settings > li")].map((li) => [li.querySelector("strong")!.textContent, li.querySelector("[data-settings]")!.textContent]);

  it("lists the apps whose settings are on their own screen; the palette's and ring's are on this page", async () => {
    await open();
    expect(rows()).toEqual([
      ["Chrono", "Open in Chrono"],
      ["Ledger", "Open in Ledger"],
    ]);
  });

  it("opens each app on its settings", async () => {
    await open();
    $<HTMLButtonElement>('[data-settings="ledger"]').click();
    expect(api.openLedger).toHaveBeenCalledWith("settings");
    $<HTMLButtonElement>('[data-settings="chrono"]').click();
    expect(api.openChrono).toHaveBeenCalledWith("settings");
  });

  it("carries each of Chrono's own settings, out of sight until looked for, opening Chrono on it", async () => {
    await open();
    const erase = [...document.querySelectorAll<HTMLElement>("#app-settings [data-finds]")].find((f) => f.textContent === "Erase tracked time")!;
    expect(erase.hidden).toBe(true);
    expect(erase.dataset.finds).toContain("delete");
    erase.querySelector("button")!.click();
    expect(api.openChrono).toHaveBeenCalledWith("settings", "delete-range");
  });
});

describe("tabs", () => {
  it("opens on Home when nothing asks otherwise", async () => {
    await open();
    expect(onTab()).toBe("home");
    // The title says how the day stands (a task due and one overdue, by default).
    await vi.waitFor(() => expect($("#dash-title").textContent).toBe("Two things left today."));
    // Settings is left and Home comes back with its title at once.
    $<HTMLButtonElement>('[data-tab="settings"]').click();
    expect($("#dash-title").textContent).toBe("Settings");
    $<HTMLButtonElement>('[data-tab="home"]').click();
    expect($("#dash-title").textContent).toBe("Two things left today.");
  });

  it("keeps the focus ring off Home's first control until a key is pressed", async () => {
    await open();
    expect(document.body.classList.contains("keys")).toBe(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    expect(document.body.classList.contains("keys")).toBe(true);
  });

  it("opens on the tab it was asked for", async () => {
    await open("settings");
    await vi.waitFor(() => expect(onTab()).toBe("settings"));
    expect($("#dash-title").textContent).toBe("Settings");
    expect($('[data-tab="settings"]').getAttribute("aria-selected")).toBe("true");
    await vi.waitFor(() => expect($("#settings-version").textContent).toBe("Kairo 1.19.3"));
  });

  it("switches with the arrows on the tabs, and Ctrl+1, Ctrl+2 or Ctrl+, anywhere", async () => {
    await open();
    const keydown = (target: EventTarget, key: string, ctrlKey = false) => target.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }));
    keydown($('[data-tab="home"]'), "ArrowRight");
    await vi.waitFor(() => expect(onTab()).toBe("settings"));
    expect(document.activeElement).toBe($('[data-tab="settings"]'));
    expect($<HTMLButtonElement>('[data-tab="home"]').tabIndex).toBe(-1);
    keydown(document, "1", true);
    await vi.waitFor(() => expect(onTab()).toBe("home"));
    keydown(document, ",", true);
    await vi.waitFor(() => expect(onTab()).toBe("settings"));
  });

  it("goes to a tab asked for later, and stays put when asked for none", async () => {
    await open();
    api.takeDashboardTab.mockResolvedValueOnce("settings");
    emit("kairo:dashboard");
    await vi.waitFor(() => expect(onTab()).toBe("settings"));
    api.takeDashboardTab.mockResolvedValueOnce(null);
    emit("kairo:dashboard");
    await vi.waitFor(() => expect(api.takeDashboardTab).toHaveBeenCalledTimes(3));
    expect(onTab()).toBe("settings");
  });

  it("stops recording a shortcut when Settings is left", async () => {
    await open("settings");
    await vi.waitFor(() => expect(onTab()).toBe("settings"));
    $("#palette-record").click();
    $<HTMLButtonElement>('[data-tab="home"]').click();
    const e = new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, cancelable: true });
    document.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(api.setPaletteShortcut).not.toHaveBeenCalled();
    expect($("#palette-record").textContent).toBe("Change");
  });
});

describe("Jumping to a setting", () => {
  it("opens Settings with the asked-for control focused", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    await open("settings#palette-suggestions");
    await vi.waitFor(() => expect(document.activeElement).toBe($("#palette-suggestions")));
    expect(onTab()).toBe("settings");
    expect($("#palette-settings").classList.contains("jumped")).toBe(true);
  });
});
