import { api, type FocusMode, type InstalledApp, type WindowLayout } from "./api";
import { confirmTwice } from "./confirm";
import { shownControl } from "./dropdown";
import { $, countOf, fmtDur, foldState, h, why } from "./ui";

// Chrono's Focus page, Modes: each a name for a way of working, with how long to focus, the block
// list that applies, the apps to open and a window layout. Typed in the palette by its name, a mode
// starts the session, applies the list, opens the apps and puts their windows in place.

/// The saved window layouts to choose from, and why windows can't be moved here (null when they can).
export interface ModeLayouts {
  saved: WindowLayout[];
  cant: string | null;
}

/// Whether two names are the same whatever the case, as the app compares them (A to Z only).
const sameName = (a: string, b: string) => a.replace(/[A-Z]/g, (c) => c.toLowerCase()) === b.replace(/[A-Z]/g, (c) => c.toLowerCase());

/// The lengths a mode offers, in minutes (one made some other way keeps its own).
const LENGTHS = [15, 25, 30, 45, 50, 60, 90, 120, 180, 240];

/// The installed apps, read the first time one is added to a mode: listing them is work.
let installed: InstalledApp[] | null = null;

/// The modes and layouts last drawn, and how many times they've been drawn: a read that finishes
/// after a newer draw doesn't put older ones back.
let drawn: { modes: FocusMode[]; layouts: ModeLayouts } | null = null;
let draws = 0;
/// Numbers each read of the layouts again, so only the newest one is drawn.
let rereads = 0;

/// Forgets the installed apps read, so the next one added reads them again.
export function forgetInstalledApps(): void {
  installed = null;
}

/// Reads the window layouts and why windows can't be moved. A read that fails gives what `was`
/// there: at first no layouts and no reason, so the modes still show.
export async function readModeLayouts(was: ModeLayouts = { saved: [], cant: null }): Promise<ModeLayouts> {
  const [saved, cant] = await Promise.all([api.layouts().catch(() => was.saved), api.cantMoveWindows().catch(() => was.cant)]);
  return { saved, cant };
}

/// What the modes show of the layouts: their names and focus labels, and the reason.
const shownOf = (l: ModeLayouts) => JSON.stringify([l.cant, l.saved.map((s) => [s.name, s.focusLabel])]);

/// Reads the layouts again, as they're saved away from this page, and redraws the modes only if
/// something they show has changed: a redraw drops what's half typed. Returns the new layouts when it
/// redrew, else null.
export async function refreshModeLayouts(shown: ModeLayouts, lists: () => string[]): Promise<ModeLayouts | null> {
  const reread = ++rereads;
  const next = await readModeLayouts(shown);
  if (reread !== rereads || shownOf(next) === shownOf(shown)) return null;
  const before = draws;
  let modes: FocusMode[];
  try {
    modes = await api.focusModes();
  } catch {
    return null;
  }
  if (reread !== rereads) return null;
  // Modes drawn while these were read, after a save say, are at least as new.
  if (draws !== before && drawn) modes = drawn.modes;
  keepingFocus(() => renderModes(modes, lists(), next));
  return next;
}

/// A mode row's controls, each found again after a redraw by its class.
const KINDS = ["mode-name", "mode-length", "mode-list", "mode-layout", "mode-remove", "mode-app-remove", "mode-app-add", "mode-app-pick"];
/// The ones that take something away: focus only goes back to the very one it was on.
const TAKE_AWAY = ["mode-remove", "mode-app-remove"];

/// Redraws the modes, putting keyboard focus, if it was among them, on the same control of the same
/// mode, and on the one shown for a select. An open app picker closes, so its place goes to the
/// button that opened it. A way out that's gone gives its place to a control that takes nothing
/// away: Add an app in the same mode, or the name of the mode beside one that's gone.
function keepingFocus(draw: () => void): void {
  const root = $("#modes");
  const had = document.activeElement;
  const row = had && root.contains(had) ? had.closest(".mode") : null;
  if (!had || !row) return draw();
  // A themed dropdown's button stands for its select, hidden beside it.
  const control = (had.classList.contains("dropdown-button") && had.parentElement?.querySelector("select")) || had;
  const kind = KINDS.find((k) => control.classList.contains(k));
  const app = control.getAttribute("data-app");
  const nameOf = (r: Element) => r.querySelector(".mode-name")?.getAttribute("value");
  const name = nameOf(row);
  const place = [...root.children].indexOf(row);
  draw();
  const rows = [...root.children];
  const same = rows.find((r) => nameOf(r) === name);
  const near = same ?? rows[Math.min(place, rows.length - 1)];
  if (!kind || !near) return;
  const find = (r: Element, k: string) => r.querySelector<HTMLElement>(`.${k}`);
  let to: HTMLElement | null | undefined;
  if (kind === "mode-app-pick") to = find(near, "mode-app-add");
  else if (!TAKE_AWAY.includes(kind)) to = find(near, kind);
  else if (!same) to = find(near, "mode-name");
  else if (kind === "mode-remove") to = find(same, kind);
  else to = [...same.querySelectorAll<HTMLElement>(".mode-app-remove")].find((b) => b.getAttribute("data-app") === app) ?? find(same, "mode-app-add");
  if (to) shownControl(to).focus();
}

/// Draws the modes, `lists` the saved block lists' names and `layouts` the saved window layouts to
/// choose from. A change saves, then redraws what was kept; a failure says why in the line beside the
/// Add button.
export function renderModes(modes: FocusMode[], lists: string[], layouts: ModeLayouts): void {
  drawn = { modes, layouts };
  draws++;
  foldState("modes", countOf(modes.length, "mode"));
  const status = $("#mode-status");
  const run = async (change: () => Promise<FocusMode[]>) => {
    try {
      const kept = await change();
      // Layouts read again while this saved are the ones to show.
      renderModes(kept, lists, drawn?.layouts ?? layouts);
      status.textContent = "";
    } catch (err) {
      status.textContent = why(err);
    }
  };
  $("#modes").replaceChildren(
    ...modes.map((m, i) => {
      const save = (next: Partial<FocusMode> & { name?: string }) => run(() => api.saveFocusMode(m.name, next.name ?? m.name, next.minutes ?? m.minutes, next.list === undefined ? m.list : next.list, next.layout === undefined ? m.layout : next.layout, next.apps ?? m.apps));

      const name = h("input", { class: "filter mode-name", value: m.name, maxlength: "30", "aria-label": "Mode name" }) as HTMLInputElement;
      name.addEventListener("change", () => save({ name: name.value }));

      const lengths = LENGTHS.includes(m.minutes) ? LENGTHS : [...LENGTHS, m.minutes].sort((a, b) => a - b);
      const length = h("select", { class: "mode-length", "aria-label": "Focus for" }, ...lengths.map((n) => h("option", { value: String(n) }, fmtDur(n * 60_000)))) as HTMLSelectElement;
      length.value = String(m.minutes);
      length.addEventListener("change", () => save({ minutes: Number(length.value) }));

      const list = h("select", { class: "mode-list", "aria-label": "Block list" }, h("option", { value: "" }, "What a session blocks"), ...lists.map((l) => h("option", { value: l }, `Your “${l}” list`))) as HTMLSelectElement;
      list.value = m.list ?? "";
      list.addEventListener("change", () => save({ list: list.value || null }));

      // With none chosen, the layout whose focus label is the mode's name applies, so that choice says so.
      const labelled = layouts.saved.find((l) => l.focusLabel !== null && sameName(l.focusLabel, m.name));
      const layout = h("select", { class: "mode-layout", "aria-label": "Window layout" }, h("option", { value: "" }, labelled ? `Your “${labelled.name}” layout, by its focus label` : "No window layout"), ...layouts.saved.map((l) => h("option", { value: l.name }, `Your “${l.name}” layout`))) as HTMLSelectElement;
      // A chosen layout that has since been removed shows as none chosen, which is how it runs.
      layout.value = layouts.saved.find((l) => m.layout !== null && sameName(l.name, m.layout))?.name ?? "";
      layout.addEventListener("change", () => save({ layout: layout.value || null }));

      const remove = h("button", { class: "link-btn mode-remove" }, "Remove") as HTMLButtonElement;
      confirmTwice(remove, () => "Press again to remove", () => run(() => api.removeFocusMode(m.name)));

      // The apps it opens, each with its way out, and a way to add another: the installed apps are
      // read when that is asked for.
      const apps = h("div", { class: "mode-apps", role: "group", "aria-label": `Apps ${m.name} opens` });
      for (const app of m.apps) {
        const out = h("button", { class: "link-btn mode-app-remove", "data-app": app.path, "aria-label": `Don't open ${app.name}`, title: `Don't open ${app.name}` }, "✕") as HTMLButtonElement;
        out.addEventListener("click", () => save({ apps: m.apps.filter((a) => a.path !== app.path) }));
        apps.append(h("span", { class: "mode-app" }, app.name, out));
      }
      const add = h("button", { class: "link-btn mode-app-add" }, m.apps.length ? "Add another app" : "Add an app") as HTMLButtonElement;
      add.addEventListener("click", async () => {
        try {
          installed ??= await api.installedApps();
        } catch (err) {
          status.textContent = why(err);
          return;
        }
        const taken = new Set(m.apps.map((a) => a.path));
        const pick = h("select", { class: "mode-app-pick", "aria-label": "App to open" }, h("option", { value: "" }, "Choose an app…"), ...installed.filter((a) => !taken.has(a.path)).map((a) => h("option", { value: a.path }, a.name))) as HTMLSelectElement;
        pick.addEventListener("change", () => {
          const chosen = installed?.find((a) => a.path === pick.value);
          if (chosen) save({ apps: [...m.apps, chosen] });
        });
        add.replaceWith(pick);
        // The themed button, not the select it is about to hide.
        shownControl(pick).focus();
      });
      apps.append(add);

      const cant = layouts.cant ? [h("p", { class: "muted mode-layout-cant", id: `mode-layout-cant-${i}` }, layouts.cant)] : [];
      if (cant.length) layout.setAttribute("aria-describedby", cant[0].id);
      return h("div", { class: "block-list mode" }, h("div", { class: "row-buttons" }, name, length, list, layout, remove), ...cant, apps);
    }),
  );
}

/// The add row: a name, and a mode of 25 minutes that blocks what a session does, to change from there.
export function setUpModeForm(lists: () => string[], layouts: () => ModeLayouts): void {
  $("#mode-add").addEventListener("click", async () => {
    const name = $<HTMLInputElement>("#mode-name");
    try {
      renderModes(await api.saveFocusMode(null, name.value, 25, null, null, []), lists(), layouts());
      name.value = "";
      $("#mode-status").textContent = "";
    } catch (err) {
      $("#mode-status").textContent = why(err);
    }
  });
}
