import "./fonts";
import "./styles.css";
import { listen } from "@tauri-apps/api/event";
import { api, type Task } from "./api";
import { useDropdowns } from "./dropdown";
import { mountDone, type DoneView } from "./ledger-done";
import { mountCalendar, type CalendarView } from "./ledger-calendar";
import { loadLine, paceLine, paceRatio, plannedMinutes } from "./ledger-cost";
import { dayHours, USUAL_DAY, type Hours } from "./ledger-free";
import { mountPlan, movedSaid, planTitle, type PlanView } from "./ledger-plan";
import { mountReview, reviewedNow, type ReviewView } from "./ledger-review";
import { drawFits, fitLines, weekReader } from "./ledger-week";
import { filterBar, filterSummary, matches, NO_FILTER, type Filter } from "./ledger-labels";
import type { NotesView } from "./ledger-notes";
import type { NoteChange } from "./note-popout";
import { renderDetail, renderTaskList, taskSummary, type LedgerActions, type NoteName, type RunningSession } from "./ledger-tasks";
import { logo } from "./logos";
import { replaceTimeInputs } from "./time-select";
import { $, flash, followTheme, savedTimerMinutes } from "./ui";
import { mountUndo } from "./undo";

// Times of day as Kairo's dropdowns rather than the system's time fields; first, before anything
// takes hold of the fields it replaces.
replaceTimeInputs();

let tasks: Task[] = [];
let session: RunningSession = null;
let selected: string | null = null;
/// The view showing: the summary line is the Tasks view's.
let shown: "tasks" | "calendar" | "notes" | "done" | "plan" | "review" | "settings" = "tasks";

/// The notes' names, for the task panel's Note row.
let noteNames: NoteName[] = [];

/// The panel opened on `id`: level with its card, so it opens in view wherever the task is in
/// the list, and the keyboard in its title.
function openedPanel(id: string) {
  const panel = $("#task-detail");
  const view = $("#view-tasks");
  const card = document.querySelector<HTMLElement>(`#task-list [data-task="${CSS.escape(id)}"]`);
  const room = view.clientHeight - panel.offsetHeight;
  // Measured against the view the panel is placed in, not the list (which sits lower in it).
  const at = card ? card.getBoundingClientRect().top - view.getBoundingClientRect().top - view.clientTop : 0;
  panel.style.top = `${Math.max(0, Math.min(at - 8, room))}px`;
  panel.querySelector<HTMLInputElement>(".detail-title")?.focus();
}

/// Closes the panel, the keyboard back on the task it was open on.
function closePanel() {
  const was = selected;
  selected = null;
  draw();
  if (was) document.querySelector<HTMLElement>(`#task-list [data-task="${CSS.escape(was)}"] .task-title`)?.focus();
}

/// A task deleted a moment ago: gone from the list at once, deleted for good when the next
/// delete comes, the view is left or the window closes. Until then Undo (or Ctrl+Z) brings it back.
const taskUndo = mountUndo($("#task-undo"));
/// Tasks deleted but still waiting on their Undo.
const deletingTasks = new Set<string>();

/// The Chrono projects' names, for a task's Project choice.
let projects: string[] = [];
/// What the lists are narrowed to, by tag or project.
let filter: Filter = NO_FILTER;

/// The tasks as shown: one waiting on its Undo is left out, and those not matching Find or the
/// tag or project chosen.
const shownTasks = () => {
  const q = taskQuery();
  return tasks.filter((t) => !deletingTasks.has(t.id) && (!q || t.title.toLowerCase().includes(q)) && matches(t, filter));
};

/// What's typed in Find a task, as it's matched.
const taskQuery = () => $<HTMLInputElement>("#task-search").value.trim().toLowerCase();

const titleOf = (id: string) => document.querySelector<HTMLElement>(`#task-list [data-task="${CSS.escape(id)}"] .task-title`);

/// A line saying what didn't work, until the next thing does.
function say(text: string) {
  $("#task-status").textContent = text;
}

/// Runs a task action, saying so if it fails rather than leaving it looking done.
async function tried(what: string, run: () => Promise<void>) {
  // Cleared first, so what the action itself says (strict mode's wait) stays.
  window.clearInterval(strictCount);
  say("");
  try {
    await run();
  } catch {
    say(`Couldn't ${what}. Try again in a moment.`);
    void refresh();
  }
}

/// The line under "Tasks": today's date, then how the list stands. (The date is part of this line,
/// not a label above the title.)
function tasksLine(list: Task[]): string {
  const date = new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  return [date, taskSummary(list), loadLine(plannedMinutes(list), usualFocusMs)].filter(Boolean).join(" · ");
}

/// What a usual day's focus holds, for the day's load; null until there are enough days to say.
let usualFocusMs: number | null = null;

/// The week of the project the Tasks list is narrowed to.
const projectWeek = weekReader(api.projectWeek, () => {
  if (shown === "tasks") drawSummary(shownTasks());
});
const readWeek = () => {
  if (shown === "tasks") projectWeek.read(filter.project);
};

/// The lines under "Tasks": how the list stands, or what it's narrowed to, and for a project what
/// of its weekly target is left and which tasks fit.
function drawSummary(visible: Task[]) {
  const kept = tasks.filter((t) => !deletingTasks.has(t.id));
  const week = projectWeek.of(filter.project);
  $("#ledger-summary").textContent = filterSummary(kept, filter, week) || tasksLine(visible);
  drawFits($("#ledger-fits"), fitLines(kept.filter((t) => matches(t, filter)), week));
}

function draw(list?: Task[]) {
  if (list) {
    tasks = list;
    readWeek();
  }
  const visible = shownTasks();
  renderTaskList($("#task-list"), visible, session, actions, selected, taskQuery());
  const panel = $("#task-detail");
  const t = visible.find((x) => x.id === selected);
  // Typing in the panel isn't undone by a redraw from elsewhere.
  if (t && !panel.contains(document.activeElement)) renderDetail(panel, t, actions, noteNames, session, projects);
  panel.hidden = !t;
  // The panel slides over the list, which keeps its width.
  $("#view-tasks").classList.toggle("detail-open", !!t);
  if (!t) selected = null;
  // Open tasks, whatever Find is showing: the sidebar says how many there are, not how many match.
  $("#count-tasks").textContent = String(tasks.filter((x) => x.doneMs === null && !deletingTasks.has(x.id)).length || "");
  drawFilters();
  if (shown === "tasks") drawSummary(visible);
  if (shown === "done") drawDone();
  if (shown === "plan") drawPlan();
  if (shown === "review") drawReview();
  if (shown === "calendar") drawCalendar();
}

/// The chips that narrow the lists to a tag or project, in Tasks and in Calendar.
function drawFilters() {
  const change = (next: Filter) => {
    filter = next;
    readWeek();
    draw();
  };
  for (const root of document.querySelectorAll<HTMLElement>(".label-filters")) filterBar(root, tasks.filter((t) => !deletingTasks.has(t.id)), filter, change);
}

let calendarView: CalendarView | null = null;

/// The Calendar view, made the first time it's shown, drawn with the tasks as they are now: one
/// waiting on its Undo is left out, and the tag or project chosen narrows it.
function drawCalendar() {
  calendarView ??= mountCalendar($("#calendar-body"), {
    events: (from, to) => api.calendarEvents(from, to),
    openTask: (id) => openTask(id),
    done: (id, done) => void actions.done(id, done),
    add: async (text, day) => {
      draw(await api.addTaskOnDay(text, day));
    },
  });
  calendarView.render(tasks.filter((t) => !deletingTasks.has(t.id) && matches(t, filter)));
}

let doneView: DoneView | null = null;

/// The Done view, made the first time it's shown, drawn with the tasks as they are now: one
/// waiting on its Undo is left out.
function drawDone() {
  doneView ??= mountDone($("#view-done"), {
    reopen: (id) => actions.done(id, false),
    remove: (id) => actions.remove(id),
    openTask: (id) => openTask(id),
  });
  doneView.render(tasks.filter((t) => !deletingTasks.has(t.id)));
}

let planView: PlanView | null = null;
/// The working day the Plan view plans in, from Ledger's settings (the usual one until they're read).
let dayHoursNow: Hours = USUAL_DAY;

/// The Plan view, made the first time it's shown, drawn with the tasks as they are now. Its title
/// follows the hour: the day is planned until five, and wrapped up after.
function drawPlan() {
  planView ??= mountPlan(
    $("#view-plan"),
    {
      // A move is made at once, and Undo (or Ctrl+Z) puts the task back where it was.
      move: (id, due, remind) =>
        void tried("move it", async () => {
          const t = tasks.find((x) => x.id === id);
          if (!t) return;
          const was = { due: t.dueDay, remind: t.remindMs };
          draw(await api.setTaskPlan(id, due, t.priority, remind));
          taskUndo.offer({
            what: t.title,
            said: movedSaid(t.title, was.due, due, remind),
            finish: () => {},
            undo: () =>
              void tried("move it back", async () => {
                const now = tasks.find((x) => x.id === id);
                draw(await api.setTaskPlan(id, was.due, now?.priority ?? t.priority, was.remind));
              }),
            focusAfter: () => document.querySelector<HTMLElement>(`#view-plan [data-task="${id}"] .plan-title`) ?? document.querySelector<HTMLElement>("#view-plan .plan-title"),
          });
        }),
      done: (id, done) => void actions.done(id, done),
      openTask: (id) => openTask(id),
    },
    () => usualFocusMs,
    Date.now,
    () => dayHoursNow,
  );
  $("#ledger-title").textContent = planTitle(Date.now());
  const open = () => tasks.filter((t) => !deletingTasks.has(t.id));
  planView.render(open());
  // Today's meetings, for the free time between them; the view draws again when they arrive. With
  // no calendar connected there are none, and the whole day counts as free.
  const day = new Date();
  const from = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const view = planView;
  void api
    .calendarEvents(from, from + 3 * 86_400_000)
    .then((events) => {
      if (shown === "plan") view.render(open(), events);
    })
    .catch(() => {});
  // The working day it plans in, which may have been changed on another computer.
  void api
    .ledgerSettings()
    .then((s) => {
      const hours = dayHours(s.dayFrom, s.dayTo);
      if (hours.fromMin === dayHoursNow.fromMin && hours.toMin === dayHoursNow.toMin) return;
      dayHoursNow = hours;
      if (shown === "plan") view.render(open());
    })
    .catch(() => {});
}

let reviewView: ReviewView | null = null;
/// The week last marked reviewed, as the page last heard.
let reviewedAt: string | null = null;

/// The tick on the Review tab: shown once the week in hand has been reviewed.
function markReviewTab() {
  const done = reviewedNow(reviewedAt, Date.now());
  $("#review-check").toggleAttribute("hidden", !done);
  $("#review-check-said").textContent = done ? " (reviewed this week)" : "";
}

/// The Review view, made the first time it's shown, drawn with the tasks as they are now. Moving
/// and deleting are Plan's and Done's own, with their Undo.
function drawReview() {
  reviewView ??= mountReview($("#view-review"), {
    move: (id, due, remind) =>
      void tried("move it", async () => {
        const t = tasks.find((x) => x.id === id);
        if (!t) return;
        const was = { due: t.dueDay, remind: t.remindMs };
        draw(await api.setTaskPlan(id, due, t.priority, remind));
        taskUndo.offer({
          what: t.title,
          said: movedSaid(t.title, was.due, due, remind),
          finish: () => {},
          undo: () =>
            void tried("move it back", async () => {
              const now = tasks.find((x) => x.id === id);
              draw(await api.setTaskPlan(id, was.due, now?.priority ?? t.priority, was.remind));
            }),
          focusAfter: () => document.querySelector<HTMLElement>(`#view-review [data-task="${id}"] button`) ?? document.querySelector<HTMLElement>("#view-review button"),
        });
      }),
    remove: (id) => actions.remove(id),
    openTask: (id) => openTask(id),
    chrono: (monday) => void api.openChrono("week", monday).catch(() => {}),
    finish: async (monday) => {
      reviewedAt = await api.markWeekReviewed(monday);
      markReviewTab();
      drawReview();
    },
  });
  reviewView.render(tasks.filter((t) => !deletingTasks.has(t.id)), reviewedAt);
  void api
    .reviewedWeek()
    .then((week) => {
      if (week === reviewedAt) return;
      reviewedAt = week;
      markReviewTab();
      if (shown === "review") reviewView?.render(tasks.filter((t) => !deletingTasks.has(t.id)), reviewedAt);
    })
    .catch(() => {});
}

/// Draws the open panel again though it has the keyboard: for what was just done from it.
function redrawPanel() {
  const t = shownTasks().find((x) => x.id === selected);
  if (t) renderDetail($("#task-detail"), t, actions, noteNames, session, projects);
}

/// Strict mode's wait before Stop works again, counted down on the status line.
let strictCount = 0;
function sayStrictWait(until: number) {
  window.clearInterval(strictCount);
  const tick = () => {
    const left = Math.ceil((until - Date.now()) / 1000);
    if (left <= 0) {
      window.clearInterval(strictCount);
      return say("Strict mode: press Stop again now to end it.");
    }
    say(`Strict mode: Stop works again in ${left} s.`);
  };
  tick();
  strictCount = window.setInterval(tick, 1000);
}

async function refresh() {
  const [list, running, notes, chrono, usual] = await Promise.all([api.tasks(), api.focus().catch(() => null), api.notes().catch(() => null), api.projects().catch(() => null), api.focusUsual().catch(() => null)]);
  usualFocusMs = usual;
  session = running ? { task: running.task, endsMs: running.startMs + running.plannedMs + running.pausedMs } : null;
  if (chrono) projects = chrono.map((p) => p.name);
  if (notes) {
    noteNames = notes.map((n) => ({ id: n.id, title: n.title }));
    $("#count-notes").textContent = String(notes.length || "");
  }
  draw(list);
}

const actions: LedgerActions = {
  // A failure is the add field's to say: it keeps what was typed.
  add: async (text) => {
    draw(await api.addTask(text));
    say("");
  },
  preview: async (text) => (await api.parseTask(text)).shown,
  done: (id, done) =>
    tried(done ? "tick it off" : "reopen it", async () => {
      draw(await api.setTaskDone(id, done));
      redrawPanel();
    }),
  start: (id) =>
    tried("start the focus session", async () => {
      await api.startFocus(savedTimerMinutes(), undefined, id);
      await refresh();
      redrawPanel();
    }),
  select: (id) => {
    if (selected === id) return closePanel();
    selected = id;
    draw();
    openedPanel(id);
  },
  rename: (id, title) => tried("rename it", async () => draw(await api.renameTask(id, title))),
  plan: (id, due, priority, remind) =>
    tried("change it", async () => {
      const list = await api.setTaskPlan(id, due, priority, remind);
      // The panel shows the new plan, though it has the focus.
      selected = id;
      tasks = list;
      const t = list.find((x) => x.id === id);
      if (t) renderDetail($("#task-detail"), t, actions, noteNames, session, projects);
      draw();
    }),
  remove: (id) => {
    if (selected === id) selected = null;
    const visible = shownTasks();
    const at = visible.findIndex((x) => x.id === id);
    // The keyboard's next place once it's gone for good: the task after it, or before it.
    const neighbour = visible[at + 1] ?? visible[at - 1];
    taskUndo.offer({
      what: visible[at]?.title ?? "the task",
      finish: () => {
        deletingTasks.delete(id);
        void api.removeTask(id).then(
          (list) => draw(list),
          () => {
            say("Couldn't delete it, so it's back in the list.");
            void refresh();
          },
        );
      },
      undo: () => {
        deletingTasks.delete(id);
        draw();
        titleOf(id)?.focus();
      },
      focusAfter: () => (neighbour && titleOf(neighbour.id)) || document.querySelector<HTMLElement>(".task-add"),
    });
    deletingTasks.add(id);
    // Was the keyboard on the task, or its panel? It moves to the one beside it, ready for the
    // next Delete; the Undo line says what went.
    const hadFocus = !!document.activeElement?.closest(`[data-task="${CSS.escape(id)}"], #task-detail`);
    draw();
    if (hadFocus) ((neighbour && titleOf(neighbour.id)) || document.querySelector<HTMLElement>(".task-add"))?.focus();
  },
  focusMinutes: () => savedTimerMinutes(),
  stop: () =>
    tried("end the session", async () => {
      const r = await api.controlFocus("stop");
      // Strict mode holds an early end back a little while; how long is counted down.
      if (r.waitUntil) sayStrictWait(r.waitUntil);
      else window.clearInterval(strictCount);
      await refresh();
      redrawPanel();
    }),
  openNote: (id) => void openNote(id),
  attach: (task, note) =>
    tried(note ? "attach the note" : "detach the note", async () => {
      const list = await api.setTaskNote(task, note);
      selected = task;
      tasks = list;
      const t = list.find((x) => x.id === task);
      if (t) renderDetail($("#task-detail"), t, actions, noteNames, session, projects);
      draw();
    }),
  labels: (task, tags, project) =>
    tried("change its tags", async () => {
      const list = await api.setTaskLabels(task, tags, project);
      selected = task;
      tasks = list;
      const t = list.find((x) => x.id === task);
      // The panel shows the new labels, though it has the keyboard.
      if (t) renderDetail($("#task-detail"), t, actions, noteNames, session, projects);
      draw();
    }),
  newProject: (task, name) =>
    tried("make the project", async () => {
      // A Chrono project needs a keyword to gather time by: its own name.
      // (Not twice: one already called that, whatever the case, is used.)
      if (!projects.some((p) => p.toLowerCase() === name.toLowerCase())) {
        const made = await api.saveProject(null, name, name);
        projects = made.map((p) => p.name);
      }
      const t = tasks.find((x) => x.id === task);
      await actions.labels(task, t?.tags ?? [], name);
    }),
  repeat: (task, repeat) =>
    tried("change how it repeats", async () => {
      const list = await api.setTaskRepeat(task, repeat);
      selected = task;
      tasks = list;
      const t = list.find((x) => x.id === task);
      // The panel shows the new rule and the due day it may have given, though it has the keyboard.
      if (t) renderDetail($("#task-detail"), t, actions, noteNames, session, projects);
      draw();
    }),
  when: (task, when) =>
    tried("change when it reminds", async () => {
      const list = await api.setTaskWhen(task, when);
      selected = task;
      tasks = list;
      const t = list.find((x) => x.id === task);
      // The panel shows the moment as kept (cleaned), though it has the keyboard.
      if (t) renderDetail($("#task-detail"), t, actions, noteNames, session, projects);
      draw();
    }),
  estimate: (task, minutes) =>
    tried("change its estimate", async () => {
      const list = await api.setTaskEstimate(task, minutes);
      selected = task;
      tasks = list;
      const t = list.find((x) => x.id === task);
      // The panel shows the estimate as kept, though it has the keyboard.
      if (t) renderDetail($("#task-detail"), t, actions, noteNames, session, projects);
      draw();
    }),
  pace: () => paceLine(paceRatio(tasks)),
  steps: (task, steps) =>
    tried("change its steps", async () => {
      const list = await api.setTaskSteps(task, steps);
      selected = task;
      tasks = list;
      const t = list.find((x) => x.id === task);
      // The panel shows the new list, though it has the keyboard.
      if (t) renderDetail($("#task-detail"), t, actions, noteNames, session, projects);
      draw();
    }),
  newNoteFor: async (task, title) => {
    const n = await api.newNote(`# ${title}

`);
    noteNames = [{ id: n.id, title: n.title }, ...noteNames];
    await actions.attach(task, n.id);
    await openNote(n.id);
  },
};

/// The Notes view, once it's loaded and made.
let notesView: NotesView | null = null;
let notesComing: Promise<NotesView> | null = null;

/// The sidebar's note count, read again: after a note is made, deleted or brought back here, so
/// it's right at once rather than at the next refresh.
async function showNoteCount() {
  const all = await api.notes().catch(() => null);
  if (all) $("#count-notes").textContent = String(all.length || "");
}

/// The Notes view, loaded and made the first time it's wanted: the editor it brings is most of
/// Ledger's code, so Ledger opens without it. Asked again while it's on its way, the same one.
function notes(): Promise<NotesView> {
  notesComing ??= import("./ledger-notes").then(
    ({ mountNotes }) =>
      (notesView = mountNotes($("#view-notes"), {
        search: (q) => api.notes(q),
        create: () => api.newNote("").finally(showNoteCount),
        save: (id, body) => api.saveNote(id, body),
        pin: (id, pinned) => api.pinNote(id, pinned),
        setPaper: (id, paper) => api.setNotePaper(id, paper),
        setStyle: (id, style) => api.setNoteStyle(id, style),
        remove: (id) => api.removeNote(id).finally(showNoteCount),
        hide: (id, waiting) => api.hideNote(id, waiting).finally(showNoteCount),
        openTask: (id) => openTask(id),
        popOut: (id) => void api.popOutNote(id),
        syncSoon: () => void api.syncSoon(),
        addPicture: (data) => api.addNotePicture(data),
        pictures: { load: (id) => api.notePicture(id) },
        clipboardPicture: () => api.clipboardPicture(),
      })),
    // Not loaded: the next time it's wanted tries again.
    (e) => {
      notesComing = null;
      throw e;
    },
  );
  return notesComing;
}

async function openNote(id: string) {
  show("notes");
  await (await notes()).open(id);
}

function openTask(id: string) {
  show("tasks");
  selected = id;
  void refresh();
}

/// Goes where whoever opened the window asked: a note or a task.
async function followOpen() {
  const asked = await api.takeLedgerOpen().catch(() => null);
  const [kind, id] = (asked ?? "").split(":");
  if (kind === "note" && id) await openNote(id);
  if (kind === "task" && id) openTask(id);
  // Kairo's App settings: Ledger's own.
  if (kind === "settings") show("settings");
  // Home's and the palette's Plan the day.
  if (kind === "plan") show("plan");
  // The weekly review notification.
  if (kind === "review") show("review");
  // The ring's New task: the Tasks view, ready to type.
  if (kind === "add") {
    show("tasks");
    document.querySelector<HTMLInputElement>(".task-add")?.focus();
  }
}

type View = "tasks" | "calendar" | "notes" | "done" | "plan" | "review" | "settings";
/// The tabs in the order they stand: the arrow keys walk them, and Ctrl+1 to 7 open them.
const VIEWS: View[] = ["tasks", "calendar", "notes", "done", "plan", "review", "settings"];

/// The tabs as one Tab stop, the chosen one; the arrows move between them.
function markTabs() {
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-view]")) {
    const on = b.dataset.view === shown;
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
  }
}

function show(view: View) {
  // Leaving a view makes a delete waiting on its Undo there final.
  // (Done shares the tasks' Undo.)
  if (view !== "tasks" && view !== "done") taskUndo.finish();
  if (view !== "notes") notesView?.finishDelete();
  shown = view;
  markTabs();
  $("#view-tasks").hidden = view !== "tasks";
  $("#view-notes").hidden = view !== "notes";
  $("#view-calendar").hidden = view !== "calendar";
  $("#view-done").hidden = view !== "done";
  $("#view-plan").hidden = view !== "plan";
  $("#view-review").hidden = view !== "review";
  $("#view-settings").hidden = view !== "settings";
  $("#task-find").hidden = view !== "tasks";
  $("#ledger-title").textContent = { tasks: "Tasks", calendar: "Calendar", notes: "Notes", done: "Done", plan: planTitle(Date.now()), review: "Review the week", settings: "Settings" }[view];
  if (view === "done") drawDone();
  if (view === "plan") drawPlan();
  if (view === "review") drawReview();
  if (view === "calendar") drawCalendar();
  // Under Plan, the date; under Tasks, the date and how the list stands.
  if (view === "tasks") {
    // The filter may have been changed in Calendar.
    readWeek();
    drawSummary(shownTasks());
  } else {
    $("#ledger-summary").textContent = view === "plan" ? new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" }) : "";
    drawFits($("#ledger-fits"), []);
  }
  // A note typed in is kept before another view takes the window.
  if (view !== "notes") void notesView?.flush();
  if (view === "notes") void notes().then((v) => v.refresh());
  if (view === "settings") void loadSettings();
}

async function loadSettings() {
  const s = await api.ledgerSettings();
  $<HTMLInputElement>("#ledger-reminders").checked = s.reminders;
  $<HTMLInputElement>("#ledger-morning").value = s.morning;
  $<HTMLInputElement>("#ledger-day-from").value = s.dayFrom;
  $<HTMLInputElement>("#ledger-day-to").value = s.dayTo;
  $<HTMLInputElement>("#ledger-plan-nudge").checked = s.planNudge;
  $<HTMLInputElement>("#ledger-wrap-nudge").checked = s.wrapNudge;
  $<HTMLInputElement>("#ledger-review-nudge").checked = s.reviewNudge;
  dayHoursNow = dayHours(s.dayFrom, s.dayTo);
  morningFollowsReminders();
}

/// The morning reminder's time, and the plan nudge that rides on it, mean nothing with reminders off.
function morningFollowsReminders() {
  const on = $<HTMLInputElement>("#ledger-reminders").checked;
  $<HTMLInputElement>("#ledger-morning").disabled = !on;
  $<HTMLInputElement>("#ledger-plan-nudge").disabled = !on;
  $<HTMLInputElement>("#ledger-wrap-nudge").disabled = !on;
  $<HTMLInputElement>("#ledger-review-nudge").disabled = !on;
}

let savedFade = 0;

/// Saves Ledger's settings, saying "Saved" for a moment as the dashboard's switches do, beside
/// what was changed: the reminders' line, or the working day's.
async function saveSettings(where = "#ledger-settings-note") {
  const note = $(where);
  window.clearTimeout(savedFade);
  // One "Saved" at a time: the other line's goes with the timer that would have faded it.
  for (const other of document.querySelectorAll("#ledger-settings-note, #ledger-planning-note")) other.textContent = "";
  try {
    const s = await api.setLedgerSettings(
      $<HTMLInputElement>("#ledger-reminders").checked,
      $<HTMLInputElement>("#ledger-morning").value,
      $<HTMLInputElement>("#ledger-day-from").value,
      $<HTMLInputElement>("#ledger-day-to").value,
    );
    $<HTMLInputElement>("#ledger-morning").value = s.morning;
    $<HTMLInputElement>("#ledger-day-from").value = s.dayFrom;
    $<HTMLInputElement>("#ledger-day-to").value = s.dayTo;
    dayHoursNow = dayHours(s.dayFrom, s.dayTo);
    note.textContent = "Saved";
    savedFade = window.setTimeout(() => (note.textContent = ""), 2500);
  } catch {
    note.textContent = "Couldn't save this. Try again in a moment.";
  }
}

followTheme();
// Kairo's own dropdowns in place of the system's lists.
useDropdowns();
document.querySelector(".wordmark")?.insertAdjacentHTML("afterbegin", logo("ledger", 30));
// Kairo is one window: this goes back to its dashboard.
$("#back-to-kairo").addEventListener("click", () => api.openDashboard());
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-view]")) b.addEventListener("click", () => show(b.dataset.view as View));
$("#ledger-reminders").addEventListener("change", () => {
  morningFollowsReminders();
  void saveSettings();
});
$("#ledger-morning").addEventListener("change", () => saveSettings());
// The morning's and the evening's nudges, each saved as it's flipped.
for (const [box, save] of [
  ["#ledger-plan-nudge", api.setPlanNudge],
  ["#ledger-wrap-nudge", api.setWrapNudge],
  ["#ledger-review-nudge", api.setReviewNudge],
] as const) {
  $(box).addEventListener("change", async () => {
    const input = $<HTMLInputElement>(box);
    const note = $(`${box}-status`);
    try {
      await save(input.checked);
      flash(note, "Saved");
    } catch {
      // The box shows what is saved, so a failed save puts it back.
      input.checked = !input.checked;
      note.textContent = "Couldn't save this. Try again in a moment.";
    }
  });
}
$("#ledger-review-test").addEventListener("click", async () => {
  const out = $("#ledger-review-test-status");
  try {
    await api.testReviewNudge();
    out.textContent = "Sent. Check your notifications.";
  } catch {
    out.textContent = "Couldn't send. Check that Kairo may show notifications.";
  }
});
$("#ledger-day-from").addEventListener("change", () => saveSettings("#ledger-planning-note"));
$("#ledger-day-to").addEventListener("change", () => saveSettings("#ledger-planning-note"));
markTabs();
// Whether this week is reviewed shows on the tab from the start, not only once Review is opened.
void api
  .reviewedWeek()
  .then((week) => {
    reviewedAt = week;
    markReviewTab();
  })
  .catch(() => {});
// Find a task: the list narrows as it's typed; Esc clears it, then leaves it.
$("#task-search").addEventListener("input", () => draw());
$("#task-search").addEventListener("keydown", (e) => {
  const field = e.target as HTMLInputElement;
  if (e.key !== "Escape" || !field.value) return;
  e.preventDefault();
  e.stopPropagation();
  field.value = "";
  draw();
});
// The tabs: the arrows move along them, as tabs do; Home and End go to the ends.
$(".tabs").addEventListener("keydown", (e) => {
  const at = VIEWS.indexOf(shown);
  const to = ({ ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: VIEWS.length - 1 } as Record<string, number>)[e.key];
  if (to === undefined) return;
  e.preventDefault();
  const view = VIEWS[(to + VIEWS.length) % VIEWS.length];
  show(view);
  document.querySelector<HTMLElement>(`[data-view="${view}"]`)?.focus();
});

/// Whether a key press belongs to something being typed in.
const typingIn = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest("input, textarea, select, [contenteditable]");

document.addEventListener("keydown", (e) => {
  // Esc closes a calendar or a dropdown open in the panel first, the panel only after.
  if (e.key === "Escape" && selected && !e.defaultPrevented && !document.querySelector('[aria-haspopup][aria-expanded="true"]')) return closePanel();
  const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
  // Ctrl+1 to 7: the views.
  if (ctrl && ["1", "2", "3", "4", "5", "6", "7"].includes(e.key)) {
    e.preventDefault();
    return show(VIEWS[Number(e.key) - 1]);
  }
  // Ctrl+N: a new note in Notes; elsewhere, the add field, ready to type a task.
  if (ctrl && e.key.toLowerCase() === "n") {
    e.preventDefault();
    if (shown === "notes") return void notes().then((v) => v.create());
    show("tasks");
    return document.querySelector<HTMLInputElement>(".task-add")?.focus();
  }
  // "/": the view's search, the notes' or the tasks'.
  if (e.key === "/" && !ctrl && !typingIn(e.target)) {
    e.preventDefault();
    if (shown === "notes") void notes().then(() => document.querySelector<HTMLInputElement>(".notes-search")?.focus());
    else if (shown === "tasks") $<HTMLInputElement>("#task-search").focus();
  }
});
void refresh().then(followOpen);
// Tasks change from Chrono, the palette and other computers too; and sessions start and end.
listen("kairo:tasks", () => refresh());
listen("kairo:sync", () => {
  void refresh();
  void notesView?.refresh();
});
listen("kairo:ledger", () => followOpen());
// A note changed in its pop-out window: taken unless it's being typed in here.
listen<NoteChange>("kairo:note", (e) => {
  const { id, from, gone } = e.payload;
  if (from === "kairo") return;
  // Notes are read again only while they show (opening the view reads them anyway), so the
  // pop-out's every save doesn't reload Ledger.
  // One deleted there is put away here even when Notes isn't showing, so it can't be typed in.
  if (gone) void notesView?.gone(id);
  else if (shown === "notes") void notesView?.refresh();
  // The sidebar's count and the task panel's note names: only a note made or deleted elsewhere
  // changes them.
  if (gone || !noteNames.some((n) => n.id === id)) void refresh();
});
setInterval(() => !document.hidden && refresh(), 10_000);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) void notesView?.flush();
  else void refresh();
});
// Typed here is in the pop-out before you can type there; closing the window keeps it too.
window.addEventListener("blur", () => void notesView?.flush());
window.addEventListener("beforeunload", () => void notesView?.flush());
window.addEventListener("pagehide", () => void notesView?.flush());
// Closing the window makes a delete waiting on its Undo final.
window.addEventListener("pagehide", () => {
  taskUndo.finish();
  notesView?.finishDelete();
});
