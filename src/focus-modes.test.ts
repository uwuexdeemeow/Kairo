import { beforeEach, describe, expect, it, vi } from "vitest";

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
import { forgetInstalledApps, readModeLayouts, refreshModeLayouts, renderModes, setUpModeForm } from "./focus-modes";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const settle = () => new Promise((r) => setTimeout(r, 0));

const word = { name: "Word", path: "shell:word" };
const chrome = { name: "Chrome", path: "shell:chrome" };
const notion = { name: "Notion", path: "shell:notion" };
const study: FocusMode = { name: "Study", minutes: 50, list: "Social", layout: null, apps: [word] };
const none = { saved: [], cant: null };
const desk = { name: "Desk", windows: [], focusLabel: null };
const books = { name: "Books", windows: [], focusLabel: "study" };

beforeEach(() => {
  document.body.innerHTML = `<div id="modes"></div><input id="mode-name" /><button id="mode-add"></button><span id="mode-status"></span>`;
  for (const fn of Object.values(api)) fn.mockReset();
  api.installedApps.mockResolvedValue([word, chrome, notion]);
  forgetInstalledApps();
});

describe("Modes on the Focus page", () => {
  it("shows each mode's name, length, block list and apps", () => {
    renderModes([study, { name: "Write", minutes: 25, list: null, layout: null, apps: [] }], ["Social", "Games"], none);
    const rows = [...document.querySelectorAll(".mode")];
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector<HTMLInputElement>(".mode-name")!.value).toBe("Study");
    expect(rows[0].querySelector<HTMLSelectElement>(".mode-length")!.value).toBe("50");
    const list = rows[0].querySelector<HTMLSelectElement>(".mode-list")!;
    expect(list.value).toBe("Social");
    expect([...list.options].map((o) => o.textContent)).toEqual(["What a session blocks", "Your “Social” list", "Your “Games” list"]);
    expect([...rows[0].querySelectorAll(".mode-app")].map((a) => a.firstChild!.textContent)).toEqual(["Word"]);
    expect(rows[0].querySelector(".mode-app-add")!.textContent).toBe("Add another app");
    // None yet: the way in says so, and no list is "what a session blocks".
    expect(rows[1].querySelector<HTMLSelectElement>(".mode-list")!.value).toBe("");
    expect(rows[1].querySelector(".mode-app-add")!.textContent).toBe("Add an app");
  });

  it("keeps a length that isn't one of the usual ones", () => {
    renderModes([{ ...study, minutes: 37 }], [], none);
    const length = $<HTMLSelectElement>(".mode-length");
    expect(length.value).toBe("37");
    expect([...length.options].map((o) => o.textContent)).toContain("37m");
  });

  it("saves a change to its length, list or name, under the name it had", async () => {
    api.saveFocusMode.mockResolvedValue([study]);
    renderModes([study], ["Social", "Games"], none);
    const length = $<HTMLSelectElement>(".mode-length");
    length.value = "90";
    length.dispatchEvent(new Event("change"));
    expect(api.saveFocusMode).toHaveBeenLastCalledWith("Study", "Study", 90, "Social", null, [word]);
    const list = $<HTMLSelectElement>(".mode-list");
    list.value = "";
    list.dispatchEvent(new Event("change"));
    expect(api.saveFocusMode).toHaveBeenLastCalledWith("Study", "Study", 50, null, null, [word]);
    const name = $<HTMLInputElement>(".mode-name");
    name.value = "Deep work";
    name.dispatchEvent(new Event("change"));
    expect(api.saveFocusMode).toHaveBeenLastCalledWith("Study", "Deep work", 50, "Social", null, [word]);
    await settle();
  });

  it("takes an app away, and says why when a change is refused", async () => {
    api.saveFocusMode.mockResolvedValueOnce([{ ...study, apps: [] }]);
    renderModes([study], ["Social"], none);
    $<HTMLButtonElement>(".mode-app-remove").click();
    expect(api.saveFocusMode).toHaveBeenLastCalledWith("Study", "Study", 50, "Social", null, []);
    await vi.waitFor(() => expect(document.querySelectorAll(".mode-app").length).toBe(0));

    api.saveFocusMode.mockRejectedValueOnce("There's already a mode called Write.");
    const name = $<HTMLInputElement>(".mode-name");
    name.value = "Write";
    name.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect($("#mode-status").textContent).toContain("There's already a mode called Write."));
  });

  it("adds an app from the installed ones, read once and not offering what it already opens", async () => {
    api.saveFocusMode.mockResolvedValue([{ ...study, apps: [word, chrome] }]);
    renderModes([study], ["Social"], none);
    $<HTMLButtonElement>(".mode-app-add").click();
    await vi.waitFor(() => expect(document.querySelector(".mode-app-pick")).not.toBeNull());
    const pick = $<HTMLSelectElement>(".mode-app-pick");
    expect([...pick.options].map((o) => o.textContent)).toEqual(["Choose an app…", "Chrome", "Notion"]);
    expect(document.activeElement).toBe(pick);
    pick.value = chrome.path;
    pick.dispatchEvent(new Event("change"));
    expect(api.saveFocusMode).toHaveBeenLastCalledWith("Study", "Study", 50, "Social", null, [word, chrome]);
    await vi.waitFor(() => expect(document.querySelectorAll(".mode-app").length).toBe(2));
    // Another one doesn't read the apps again.
    $<HTMLButtonElement>(".mode-app-add").click();
    await vi.waitFor(() => expect(document.querySelector(".mode-app-pick")).not.toBeNull());
    expect(api.installedApps).toHaveBeenCalledTimes(1);
  });

  it("removes a mode on the second click only", async () => {
    api.removeFocusMode.mockResolvedValue([]);
    renderModes([study], [], none);
    const remove = $<HTMLButtonElement>(".mode .link-btn:not(.mode-app-remove):not(.mode-app-add)");
    remove.click();
    expect(api.removeFocusMode).not.toHaveBeenCalled();
    expect(remove.textContent).toBe("Press again to remove");
    remove.click();
    expect(api.removeFocusMode).toHaveBeenCalledWith("Study");
    await vi.waitFor(() => expect(document.querySelectorAll(".mode").length).toBe(0));
  });

  it("adds a mode of 25 minutes by its name, and says why when it can't", async () => {
    setUpModeForm(() => ["Social"], () => none);
    api.saveFocusMode.mockResolvedValueOnce([{ name: "Study", minutes: 25, list: null, layout: null, apps: [] }]);
    $<HTMLInputElement>("#mode-name").value = "Study";
    $<HTMLButtonElement>("#mode-add").click();
    expect(api.saveFocusMode).toHaveBeenLastCalledWith(null, "Study", 25, null, null, []);
    await vi.waitFor(() => expect(document.querySelectorAll(".mode").length).toBe(1));
    expect($<HTMLInputElement>("#mode-name").value).toBe("");

    api.saveFocusMode.mockRejectedValueOnce("Give the mode a name.");
    $<HTMLButtonElement>("#mode-add").click();
    await vi.waitFor(() => expect($("#mode-status").textContent).toBe("Give the mode a name."));
  });

  it("offers the saved layouts, and says which one the name picks", () => {
    renderModes([study], [], { saved: [desk, books], cant: null });
    const pick = $<HTMLSelectElement>(".mode-layout");
    expect(pick.getAttribute("aria-label")).toBe("Window layout");
    expect(pick.value).toBe("");
    expect([...pick.options].map((o) => o.textContent)).toEqual(["Your “Books” layout, by its focus label", "Your “Desk” layout", "Your “Books” layout"]);
    renderModes([{ ...study, name: "Write" }], [], { saved: [desk], cant: null });
    expect($<HTMLSelectElement>(".mode-layout").options[0].textContent).toBe("No window layout");
  });

  it("saves the layout chosen", async () => {
    api.saveFocusMode.mockResolvedValue([study]);
    renderModes([study], ["Social"], { saved: [desk], cant: null });
    const pick = $<HTMLSelectElement>(".mode-layout");
    pick.value = "Desk";
    pick.dispatchEvent(new Event("change"));
    expect(api.saveFocusMode).toHaveBeenLastCalledWith("Study", "Study", 50, "Social", "Desk", [word]);
    await settle();
  });

  it("shows the layout chosen, and keeps it when something else changes", async () => {
    const chosen = { ...study, layout: "Desk" };
    api.saveFocusMode.mockResolvedValue([chosen]);
    renderModes([chosen], ["Social"], { saved: [desk], cant: null });
    expect($<HTMLSelectElement>(".mode-layout").value).toBe("Desk");
    const length = $<HTMLSelectElement>(".mode-length");
    length.value = "90";
    length.dispatchEvent(new Event("change"));
    expect(api.saveFocusMode).toHaveBeenLastCalledWith("Study", "Study", 90, "Social", "Desk", [word]);
    await settle();
    // Redrawn after the save, the layouts are still offered.
    expect($<HTMLSelectElement>(".mode-layout").value).toBe("Desk");
  });

  it("says why layouts can't be applied here", () => {
    renderModes([study], [], { saved: [desk], cant: "Wayland doesn't let apps move other apps' windows." });
    expect($(".mode-layout-cant").textContent).toContain("Wayland");
    renderModes([study], [], none);
    expect(document.querySelector(".mode-layout-cant")).toBeNull();
    expect($(".mode-layout").hasAttribute("aria-describedby")).toBe(false);
  });

  it("ties each row's reason to its layout choice", () => {
    renderModes([study, { ...study, name: "Write" }], [], { saved: [desk], cant: "Wayland doesn't let apps move other apps' windows." });
    const ids = [...document.querySelectorAll(".mode")].map((row) => {
      const id = row.querySelector(".mode-layout-cant")!.id;
      expect(id).not.toBe("");
      expect(row.querySelector(".mode-layout")!.getAttribute("aria-describedby")).toBe(id);
      return id;
    });
    expect(new Set(ids).size).toBe(2);
  });
});

describe("Reading the window layouts for the modes", () => {
  it("reads the layouts and why windows can't be moved", async () => {
    api.layouts.mockResolvedValue([desk]);
    api.cantMoveWindows.mockResolvedValue("Not here.");
    expect(await readModeLayouts()).toEqual({ saved: [desk], cant: "Not here." });
  });

  it("falls back to no layouts or no reason, so the modes still show", async () => {
    api.layouts.mockRejectedValue("No.");
    api.cantMoveWindows.mockResolvedValue("Not here.");
    expect(await readModeLayouts()).toEqual({ saved: [], cant: "Not here." });
    api.layouts.mockResolvedValue([desk]);
    api.cantMoveWindows.mockRejectedValue("No.");
    expect(await readModeLayouts()).toEqual({ saved: [desk], cant: null });
  });
});

describe("Coming back to the Focus page", () => {
  const lists = () => ["Social"];
  const shown = { saved: [desk], cant: null };

  beforeEach(() => {
    api.focusModes.mockResolvedValue([study]);
    api.layouts.mockResolvedValue([desk]);
    api.cantMoveWindows.mockResolvedValue(null);
  });

  it.each([
    ["a new layout", [desk, books], null],
    ["a removed layout", [], null],
    ["a changed focus label", [{ ...desk, focusLabel: "study" }], null],
    ["a renamed layout", [{ ...desk, name: "Table" }], null],
    ["a new reason", [desk], "Not here."],
  ])("redraws the modes for %s", async (_what, saved, cant) => {
    renderModes([study], ["Social"], shown);
    const before = $(".mode");
    api.layouts.mockResolvedValue(saved);
    api.cantMoveWindows.mockResolvedValue(cant);
    expect(await refreshModeLayouts(shown, lists)).toEqual({ saved, cant });
    expect($(".mode")).not.toBe(before);
    expect($<HTMLSelectElement>(".mode-layout").options.length).toBe(saved.length + 1);
    expect(document.querySelector(".mode-layout-cant")?.textContent ?? null).toBe(cant);
  });

  it("leaves a half-typed name, an open app picker and focus alone when nothing shown has changed", async () => {
    renderModes([study], ["Social"], shown);
    $<HTMLButtonElement>(".mode-app-add").click();
    await vi.waitFor(() => expect(document.querySelector(".mode-app-pick")).not.toBeNull());
    const pick = $(".mode-app-pick");
    const name = $<HTMLInputElement>(".mode-name");
    name.value = "Stu";
    name.focus();
    // The same layouts, one saved again with its windows elsewhere: nothing shown differs.
    api.layouts.mockResolvedValue([{ ...desk, windows: [{}] }]);
    expect(await refreshModeLayouts(shown, lists)).toBeNull();
    expect($(".mode-name")).toBe(name);
    expect(name.value).toBe("Stu");
    expect($(".mode-app-pick")).toBe(pick);
    expect(document.activeElement).toBe(name);
    expect(api.focusModes).not.toHaveBeenCalled();
  });

  it.each(["layouts", "cantMoveWindows", "focusModes"] as const)("leaves what's shown alone when %s can't be read", async (read) => {
    const was = { saved: [desk], cant: "Not here." };
    api.cantMoveWindows.mockResolvedValue("Not here.");
    // For the modes to be read at all, something has to have changed.
    if (read === "focusModes") api.layouts.mockResolvedValue([desk, books]);
    api[read].mockRejectedValue("No.");
    renderModes([study], ["Social"], was);
    const before = $(".mode");
    expect(await refreshModeLayouts(was, lists)).toBeNull();
    expect($(".mode")).toBe(before);
  });

  it.each([".mode-name", ".mode-length", ".mode-list", ".mode-layout", ".mode .row-buttons button", ".mode-app-remove", ".mode-app-add"])("keeps keyboard focus on %s of the same mode", async (control) => {
    const write = { ...study, name: "Write" };
    api.focusModes.mockResolvedValue([study, write]);
    api.layouts.mockResolvedValue([desk, books]);
    renderModes([study, write], ["Social"], shown);
    const second = () => document.querySelectorAll(".mode")[1].querySelector<HTMLElement>(control.replace(".mode ", ""))!;
    const before = second();
    before.focus();
    await refreshModeLayouts(shown, lists);
    expect(second()).not.toBe(before);
    expect(document.activeElement).toBe(second());
  });

  it("follows the mode by name, and puts focus on Add an app where a picker was open", async () => {
    const write = { ...study, name: "Write" };
    api.focusModes.mockResolvedValue([write, study]);
    api.layouts.mockResolvedValue([desk, books]);
    renderModes([study, write], ["Social"], shown);
    $<HTMLButtonElement>(".mode-app-add").click();
    await vi.waitFor(() => expect(document.activeElement).toBe($(".mode-app-pick")));
    await refreshModeLayouts(shown, lists);
    expect(document.activeElement).toBe(document.querySelectorAll(".mode")[1].querySelector(".mode-app-add"));
  });

  it("keeps the newer layouts when two reads finish out of order", async () => {
    const table = { ...desk, name: "Table" };
    let older!: (l: unknown[]) => void;
    api.layouts.mockReturnValueOnce(new Promise((r) => (older = r))).mockResolvedValueOnce([desk, table]);
    renderModes([study], ["Social"], shown);
    const first = refreshModeLayouts(shown, lists);
    expect(await refreshModeLayouts(shown, lists)).toEqual({ saved: [desk, table], cant: null });
    older([desk, books]);
    expect(await first).toBeNull();
    expect([...$<HTMLSelectElement>(".mode-layout").options].map((o) => o.value)).toEqual(["", "Desk", "Table"]);
  });

  it("redraws a save that finishes after a refresh with the layouts read since", async () => {
    let saved!: (m: FocusMode[]) => void;
    api.saveFocusMode.mockReturnValue(new Promise((r) => (saved = r)));
    api.layouts.mockResolvedValue([desk, books]);
    renderModes([study], ["Social"], shown);
    const length = $<HTMLSelectElement>(".mode-length");
    length.value = "90";
    length.dispatchEvent(new Event("change"));
    await refreshModeLayouts(shown, lists);
    saved([{ ...study, minutes: 90 }]);
    await settle();
    expect($<HTMLSelectElement>(".mode-length").value).toBe("90");
    expect($<HTMLSelectElement>(".mode-layout").options.length).toBe(3);
  });

  it("doesn't put back modes older than a save drawn while it read them", async () => {
    let read!: (m: FocusMode[]) => void;
    api.focusModes.mockReturnValue(new Promise((r) => (read = r)));
    api.saveFocusMode.mockResolvedValue([{ ...study, minutes: 90 }]);
    api.layouts.mockResolvedValue([desk, books]);
    renderModes([study], ["Social"], shown);
    const refresh = refreshModeLayouts(shown, lists);
    await vi.waitFor(() => expect(api.focusModes).toHaveBeenCalled());
    const length = $<HTMLSelectElement>(".mode-length");
    length.value = "90";
    length.dispatchEvent(new Event("change"));
    await settle();
    read([study]);
    await refresh;
    expect($<HTMLSelectElement>(".mode-length").value).toBe("90");
    expect($<HTMLSelectElement>(".mode-layout").options.length).toBe(3);
  });

  it("doesn't take focus from outside the modes", async () => {
    api.layouts.mockResolvedValue([desk, books]);
    renderModes([study], ["Social"], shown);
    $("#mode-name").focus();
    await refreshModeLayouts(shown, lists);
    expect(document.activeElement).toBe($("#mode-name"));
  });
});
