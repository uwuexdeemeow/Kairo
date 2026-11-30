import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  saveFocusMode: vi.fn(),
  removeFocusMode: vi.fn(),
  installedApps: vi.fn(),
  focusModes: vi.fn(),
  layouts: vi.fn(),
  cantMoveWindows: vi.fn(),
}));
vi.mock("./api", () => ({ api }));

import type { FocusMode } from "./api";
import { shownControl, useDropdowns } from "./dropdown";
import { forgetInstalledApps, refreshModeLayouts, renderModes } from "./focus-modes";

// The modes as the app draws them: every select wrapped in its themed button, which is what holds
// keyboard focus.

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
// The page's MutationObservers answer after the current task.
const settle = () => new Promise((r) => setTimeout(r, 0));

const word = { name: "Word", path: "shell:word" };
const chrome = { name: "Chrome", path: "shell:chrome" };
const study: FocusMode = { name: "Study", minutes: 50, list: "Social", layout: null, apps: [word, chrome] };
const write: FocusMode = { ...study, name: "Write" };
const desk = { name: "Desk", windows: [], focusLabel: null };
const books = { name: "Books", windows: [], focusLabel: "study" };
const shown = { saved: [desk], cant: null };
const lists = () => ["Social"];

const rowOf = (name: string) => [...document.querySelectorAll(".mode")].find((r) => r.querySelector<HTMLInputElement>(".mode-name")!.value === name)!;
/// What's on screen for the control `sel` in mode `name`'s row.
const seen = (name: string, sel: string) => shownControl(rowOf(name).querySelector<HTMLElement>(sel)!);
const appOut = (name: string, app: string) => rowOf(name).querySelector<HTMLElement>(`.mode-app-remove[aria-label="Don't open ${app}"]`)!;

beforeAll(() => useDropdowns());

beforeEach(() => {
  document.body.innerHTML = `<div id="modes"></div><input id="mode-name" /><button id="mode-add"></button><span id="mode-status"></span>`;
  for (const fn of Object.values(api)) fn.mockReset();
  api.installedApps.mockResolvedValue([word, chrome]);
  api.focusModes.mockResolvedValue([study, write]);
  api.layouts.mockResolvedValue([desk, books]);
  api.cantMoveWindows.mockResolvedValue(null);
  forgetInstalledApps();
});

/// Draws the modes, lets the dropdowns take over, and focuses `el()` as the user would see it.
async function focused(el: () => HTMLElement, layouts = shown) {
  renderModes([study, write], ["Social"], layouts);
  await settle();
  const target = el();
  target.focus();
  expect(document.activeElement).toBe(target);
  return target;
}

describe("Coming back to the Focus page, with the themed dropdowns", () => {
  it.each([".mode-name", ".mode-length", ".mode-list", ".mode-layout", ".mode-app-add"])("keeps focus on %s of the same mode, as shown", async (sel) => {
    const before = await focused(() => seen("Write", sel));
    await refreshModeLayouts(shown, lists);
    expect(seen("Write", sel)).not.toBe(before);
    expect(document.activeElement).toBe(seen("Write", sel));
    expect(document.activeElement!.getAttribute("aria-hidden")).toBeNull();
  });

  it("keeps focus on a mode's Remove when that mode is still there", async () => {
    await focused(() => seen("Write", ".row-buttons > .link-btn"));
    await refreshModeLayouts(shown, lists);
    expect(document.activeElement).toBe(seen("Write", ".row-buttons > .link-btn"));
  });

  it("follows an app's way out by the app, not by its place", async () => {
    await focused(() => appOut("Write", "Word"));
    api.focusModes.mockResolvedValue([study, { ...write, apps: [chrome, word] }]);
    await refreshModeLayouts(shown, lists);
    expect(document.activeElement).toBe(appOut("Write", "Word"));
  });

  it("puts focus on Add an app, not another app's way out, when the app has gone", async () => {
    await focused(() => appOut("Write", "Chrome"));
    api.focusModes.mockResolvedValue([study, { ...write, apps: [word] }]);
    await refreshModeLayouts(shown, lists);
    expect(document.activeElement).toBe(seen("Write", ".mode-app-add"));
  });

  it("never lands on another mode's Remove when the mode has gone", async () => {
    await focused(() => seen("Write", ".row-buttons > .link-btn"));
    api.focusModes.mockResolvedValue([study]);
    await refreshModeLayouts(shown, lists);
    expect(document.activeElement).toBe(seen("Study", ".mode-name"));
  });

  it("never lands on another mode's app way out when the mode has gone", async () => {
    await focused(() => appOut("Write", "Word"));
    api.focusModes.mockResolvedValue([study]);
    await refreshModeLayouts(shown, lists);
    expect(document.activeElement).toBe(seen("Study", ".mode-name"));
  });

  it("follows focus moved within the modes while the layouts were read", async () => {
    let give!: (m: FocusMode[]) => void;
    api.focusModes.mockReturnValue(new Promise((r) => (give = r)));
    await focused(() => seen("Write", ".mode-layout"));
    const refresh = refreshModeLayouts(shown, lists);
    await vi.waitFor(() => expect(api.focusModes).toHaveBeenCalled());
    seen("Study", ".mode-length").focus();
    give([study, write]);
    await refresh;
    expect(document.activeElement).toBe(seen("Study", ".mode-length"));
  });

  it("leaves focus moved out of the modes while the layouts were read", async () => {
    let give!: (m: FocusMode[]) => void;
    api.focusModes.mockReturnValue(new Promise((r) => (give = r)));
    await focused(() => seen("Write", ".mode-layout"));
    const refresh = refreshModeLayouts(shown, lists);
    await vi.waitFor(() => expect(api.focusModes).toHaveBeenCalled());
    $("#mode-name").focus();
    give([study, write]);
    await refresh;
    expect(document.activeElement).toBe($("#mode-name"));
  });

  it("describes the layout choice, as shown, by why windows can't be moved", async () => {
    renderModes([study, write], ["Social"], { saved: [desk], cant: "Wayland doesn't let apps move other apps' windows." });
    await settle();
    for (const name of ["Study", "Write"]) {
      const reason = rowOf(name).querySelector(".mode-layout-cant")!;
      expect(seen(name, ".mode-layout").getAttribute("aria-describedby")).toBe(reason.id);
    }
    renderModes([study], ["Social"], { saved: [desk], cant: null });
    await settle();
    expect(seen("Study", ".mode-layout").hasAttribute("aria-describedby")).toBe(false);
  });
});

describe("Adding an app, with the themed dropdowns", () => {
  it("leaves the keyboard on the app list as shown", async () => {
    renderModes([{ ...study, apps: [] }], ["Social"], shown);
    await settle();
    seen("Study", ".mode-app-add").click();
    await settle();
    expect(document.activeElement).toBe(seen("Study", ".mode-app-pick"));
    expect(document.activeElement!.getAttribute("aria-hidden")).toBeNull();
  });
});
