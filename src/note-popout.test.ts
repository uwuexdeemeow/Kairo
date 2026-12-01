import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "./api";
import { mountPopout, type PopoutActions } from "./note-popout";
import { keyIn, NO_PICTURES, selectIn, textIn, typeIn, viewIn } from "./note-test-helpers";

const note = (id: string, body: string, extra: Partial<Note> = {}): Note => ({
  id,
  title: body.split("\n")[0].replace(/^#+\s*/, "") || "New note",
  body,
  createdMs: 0,
  editedMs: 0,
  pinned: false,
  paper: "lined",
  font: "mono",
  size: "medium",
  tint: "usual",
  tasks: [],
  ...extra,
});

let root: HTMLElement;
let kept: Record<string, Note>;
let hidden: Record<string, Note>;
let act: { [K in Exclude<keyof PopoutActions, "pictures" | "addPicture" | "clipboardPicture">]: ReturnType<typeof vi.fn> } & Pick<PopoutActions, "pictures" | "addPicture" | "clipboardPicture">;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  document.body.innerHTML = `<div id="root"></div>`;
  root = document.getElementById("root")!;
  hidden = {};
  kept = { a: note("a", "# Plan\n- [ ] intro"), b: note("b", "Shopping") };
  act = {
    load: vi.fn(async (id: string) => kept[id] ?? null),
    search: vi.fn(async (q: string) => Object.values(kept).filter((n) => n.body.toLowerCase().includes(q.toLowerCase()))),
    create: vi.fn(async () => (kept.new = note("new", ""))),
    save: vi.fn(async (id: string, body: string) => (kept[id] ? (kept[id] = note(id, body)) : null)),
    setPaper: vi.fn(async () => {}),
    setStyle: vi.fn(async () => {}),
    hide: vi.fn(async (id: string, waiting: boolean) => {
      if (waiting && kept[id]) [hidden[id], kept[id]] = [kept[id], undefined!], delete kept[id];
      else if (!waiting && hidden[id]) [kept[id]] = [hidden[id]], delete hidden[id];
    }),
    remove: vi.fn(async (id: string) => void delete hidden[id]),
    setTitle: vi.fn(),
    onTop: vi.fn(async () => true),
    setOnTop: vi.fn(async () => {}),
    openInLedger: vi.fn(),
    syncSoon: vi.fn(),
    ...NO_PICTURES,
  };
});

afterEach(() => vi.useRealTimers());

const content = () => viewIn(root)!.contentDOM;
const type = (text: string) => typeIn(root, text);
const foot = () => root.querySelector(".note-foot")!.textContent;
const rows = () => [...root.querySelectorAll(".popout-row strong")].map((r) => r.textContent);

describe("the popped-out note", () => {
  it("shows the note it's given, its title on the window", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    expect(textIn(root)).toBe("# Plan\n- [ ] intro");
    expect(act.setTitle).toHaveBeenCalledWith("Plan");
    expect(foot()).toContain("Saved");
    expect(foot()).toContain("2 words");
  });

  it("shows the list when the note can't be found", async () => {
    const pop = mountPopout(root, act);
    await pop.show("gone");
    await vi.waitFor(() => expect(rows()).toEqual(["Plan", "Shopping"]));
  });

  it("saves a moment after typing stops, and retitles the window", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    type("# Essay\n- [ ] intro");
    expect(foot()).not.toContain("Saving");
    expect(act.save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(act.save).toHaveBeenCalledWith("a", "# Essay\n- [ ] intro");
    await vi.waitFor(() => expect(foot()).toContain("Saved"));
    expect(act.setTitle).toHaveBeenLastCalledWith("Essay");
    expect(foot()).toContain("Saved");
  });

  it("saves at once when asked, as when the window loses focus", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    type("# Plan\nmore");
    await pop.flush();
    expect(act.save).toHaveBeenCalledWith("a", "# Plan\nmore");
  });

  it("takes a change made in another window when nothing is unsaved, keeping the caret", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    selectIn(root, 3);
    kept.a = note("a", "# Plan\n- [x] intro");
    await pop.changed({ id: "a", from: "kairo", gone: false });
    expect(textIn(root)).toBe("# Plan\n- [x] intro");
    expect(viewIn(root)!.state.selection.main.from).toBe(3);
  });

  it("keeps its own typing over a change from elsewhere", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    type("# Plan\nmine");
    kept.a = note("a", "# Plan\ntheirs");
    await pop.changed({ id: "a", from: "kairo", gone: false });
    expect(textIn(root)).toBe("# Plan\nmine");
  });

  it("ignores its own changes and other notes'", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    act.load.mockClear();
    act.search.mockClear();
    await pop.changed({ id: "a", from: "note", gone: false });
    await pop.changed({ id: "b", from: "kairo", gone: false });
    expect(act.load).not.toHaveBeenCalled();
    expect(act.search).not.toHaveBeenCalled();
  });

  it("goes back to the list when the note is deleted, here or on another computer", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    delete kept.a;
    await pop.changed({ id: "a", from: "kairo", gone: true });
    await vi.waitFor(() => expect(rows()).toEqual(["Shopping"]));
    // After a sync, a note that's no longer there.
    await pop.show("b");
    delete kept.b;
    await pop.refresh();
    await vi.waitFor(() => expect(root.querySelector(".popout-list")).not.toBeNull());
  });

  it("stays on a note whose save is failing rather than lose its typing", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    act.save.mockRejectedValue("database is locked");
    type("# Plan\nnot kept");
    await pop.show("b");
    expect(textIn(root)).toBe("# Plan\nnot kept");
    await pop.list();
    expect(root.querySelector(".popout-list")).toBeNull();
    expect(textIn(root)).toBe("# Plan\nnot kept");
  });

  it("saves the note it shows before switching to another", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    type("# Plan\nunsaved");
    await pop.show("b");
    expect(act.save).toHaveBeenCalledWith("a", "# Plan\nunsaved");
    expect(textIn(root)).toBe("Shopping");
    expect(act.setTitle).toHaveBeenLastCalledWith("Shopping");
  });

  it("floats on top as set, and its button turns it off and on", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    const pin = root.querySelector<HTMLButtonElement>('[data-tool="on-top"]')!;
    await vi.waitFor(() => expect(pin.getAttribute("aria-pressed")).toBe("true"));
    pin.click();
    await vi.waitFor(() => expect(act.setOnTop).toHaveBeenCalledWith(false));
    expect(pin.getAttribute("aria-pressed")).toBe("false");
    pin.click();
    await vi.waitFor(() => expect(act.setOnTop).toHaveBeenLastCalledWith(true));
  });

  it("folds the window's tools into ⋯, which keeps on top, opens Ledger, and closes on Esc", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    const more = root.querySelector<HTMLButtonElement>('[data-tool="more"]')!;
    const menu = root.querySelector<HTMLElement>(".popout-more-menu")!;
    expect(menu.hidden).toBe(true);
    more.click();
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(menu.querySelector("button"));
    expect(more.getAttribute("aria-label")).toBe("Window options");
    // The arrows go from item to item, round from the last to the first.
    const items = [...menu.querySelectorAll<HTMLButtonElement>("button")];
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(items[1]);
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(items[items.length - 1]);
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(items[0]);
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(more);
    // Esc closed the menu, not the note.
    expect(viewIn(root)).not.toBeNull();
    more.click();
    const [keep, ledger] = menu.querySelectorAll<HTMLButtonElement>("button");
    // It is a menu to assistive technology, its items what they are.
    expect(menu.getAttribute("role")).toBe("menu");
    expect(keep.getAttribute("role")).toBe("menuitemcheckbox");
    expect(ledger.getAttribute("role")).toBe("menuitem");
    expect(keep.getAttribute("aria-checked")).toBe("true");
    keep.click();
    expect(act.setOnTop).toHaveBeenLastCalledWith(false);
    expect(root.querySelector('[data-tool="on-top"]')!.getAttribute("aria-pressed")).toBe("false");
    // Choosing one hands the keyboard back to ⋯, not to the page, so Esc and Ctrl+N keep working.
    expect(document.activeElement).toBe(more);
    expect(keep.getAttribute("aria-checked")).toBe("false");
    more.click();
    ledger.click();
    // Opening Ledger leaves the keyboard in the note.
    expect(document.activeElement).toBe(content());
    await vi.waitFor(() => expect(act.openInLedger).toHaveBeenCalledWith("a"));
  });

  it("opens ⋯ with the down arrow from its button", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    const more = root.querySelector<HTMLButtonElement>('[data-tool="more"]')!;
    const menu = root.querySelector<HTMLElement>(".popout-more-menu")!;
    more.focus();
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(menu.hidden).toBe(false);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(menu.querySelector("button"));
  });

  it("opens the note in Ledger, saving first", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    type("# Plan\nlast words");
    root.querySelector<HTMLButtonElement>('[data-tool="ledger"]')!.click();
    await vi.waitFor(() => expect(act.openInLedger).toHaveBeenCalledWith("a"));
    expect(act.save).toHaveBeenCalledWith("a", "# Plan\nlast words");
  });

  it("has bold, italic and checkbox tools", async () => {
    const pop = mountPopout(root, act);
    await pop.show("b");
    selectIn(root, 0, 8);
    root.querySelector<HTMLButtonElement>('[data-tool="bold"]')!.click();
    expect(textIn(root)).toBe("**Shopping**");
    root.querySelector<HTMLButtonElement>('[data-tool="box"]')!.click();
    expect(textIn(root)).toBe("- [ ] **Shopping**");
  });
});

describe("the list of notes in the pop-out", () => {
  it("lists the notes, titled Notes, with each one's text under its title", async () => {
    kept.a = note("a", "# Plan\n- [ ] intro", { pinned: true });
    const pop = mountPopout(root, act);
    await pop.list();
    await vi.waitFor(() => expect(rows()).toEqual(["Plan", "Shopping"]));
    expect(act.setTitle).toHaveBeenLastCalledWith("Notes");
    expect(root.querySelector('.popout-row[data-note="a"]')!.classList.contains("pinned")).toBe(true);
    expect(root.querySelector('.popout-row[data-note="a"] .popout-row-preview')!.textContent).toBe("intro");
  });

  it("keeps each note a button inside its list item, for screen readers", async () => {
    const pop = mountPopout(root, act);
    await pop.list();
    await vi.waitFor(() => expect(rows().length).toBe(2));
    const items = [...root.querySelectorAll('.popout-list > [role="listitem"]')];
    expect(items.length).toBe(2);
    for (const item of items) {
      const button = item.querySelector("button.popout-row")!;
      expect(button.hasAttribute("role")).toBe(false);
    }
  });

  it("searches as you type", async () => {
    const pop = mountPopout(root, act);
    await pop.list();
    const search = root.querySelector<HTMLInputElement>(".popout-search")!;
    search.value = "shop";
    search.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(rows()).toEqual(["Shopping"]));
  });

  it("opens a note from the list, and ☰ goes back to it", async () => {
    const pop = mountPopout(root, act);
    await pop.list();
    await vi.waitFor(() => expect(rows().length).toBe(2));
    root.querySelector<HTMLButtonElement>('.popout-row[data-note="b"]')!.click();
    await vi.waitFor(() => expect(textIn(root)).toBe("Shopping"));
    expect(act.setTitle).toHaveBeenLastCalledWith("Shopping");
    type("Shopping\nmilk");
    root.querySelector<HTMLButtonElement>('[data-tool="list"]')!.click();
    await vi.waitFor(() => expect(root.querySelector(".popout-list")).not.toBeNull());
    // What was typed is kept on the way back.
    expect(act.save).toHaveBeenCalledWith("b", "Shopping\nmilk");
    expect(act.setTitle).toHaveBeenLastCalledWith("Notes");
  });

  it("makes a new note and opens it, ready to type", async () => {
    const pop = mountPopout(root, act);
    await pop.list();
    root.querySelector<HTMLButtonElement>(".popout-new")!.click();
    await vi.waitFor(() => expect(act.create).toHaveBeenCalled());
    await vi.waitFor(() => expect(viewIn(root)).not.toBeNull());
    expect(document.activeElement).toBe(content());
  });

  it("says how many notes a search found, for a screen reader, and nothing for an empty box", async () => {
    const pop = mountPopout(root, act);
    await pop.list();
    await vi.waitFor(() => expect(rows().length).toBe(2));
    const said = () => root.querySelector(".sr-only[role=status]")!.textContent;
    expect(said()).toBe("");
    const search = root.querySelector<HTMLInputElement>(".popout-search")!;
    search.value = "shop";
    search.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(said()).toBe("1 note"));
    search.value = "zzzz";
    search.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(said()).toBe("No notes match"));
    search.value = "";
    search.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(said()).toBe(""));
  });

  it("goes through the list from the keyboard: Enter opens the top match, the arrows move", async () => {
    const pop = mountPopout(root, act);
    await pop.list();
    await vi.waitFor(() => expect(rows().length).toBe(2));
    const search = root.querySelector<HTMLInputElement>(".popout-search")!;
    const press = (el: Element, key: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    press(search, "ArrowDown");
    expect(document.activeElement).toBe(root.querySelectorAll(".popout-row")[0]);
    press(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(root.querySelectorAll(".popout-row")[1]);
    press(document.activeElement!, "ArrowUp");
    press(document.activeElement!, "ArrowUp");
    expect(document.activeElement).toBe(search);
    search.value = "shop";
    search.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(rows()).toEqual(["Shopping"]));
    press(search, "Enter");
    await vi.waitFor(() => expect(textIn(root)).toBe("Shopping"));
    // Esc goes back to the list.
    keyIn(root, { key: "Escape" });
    await vi.waitFor(() => expect(root.querySelector(".popout-search")).not.toBeNull());
  });

  it("starts a note with Ctrl+N, titled with what was searched for", async () => {
    const pop = mountPopout(root, act);
    await pop.list();
    const search = root.querySelector<HTMLInputElement>(".popout-search")!;
    search.value = "Groceries";
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "n", ctrlKey: true, bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(act.create).toHaveBeenCalledWith("Groceries\n"));
    await vi.waitFor(() => expect(viewIn(root)).not.toBeNull());
  });

  it("says when a note couldn't be started, read or opened, keeping the list", async () => {
    const pop = mountPopout(root, act);
    act.search.mockRejectedValueOnce(new Error("busy"));
    await pop.list();
    await vi.waitFor(() => expect(root.textContent).toContain("Couldn't read your notes."));
    root.querySelector<HTMLButtonElement>(".popout-empty .link-btn")!.click();
    await vi.waitFor(() => expect(rows().length).toBe(2));
    act.create.mockRejectedValueOnce(new Error("busy"));
    root.querySelector<HTMLButtonElement>(".popout-new")!.click();
    await vi.waitFor(() => expect(root.querySelector("[role=status]")!.textContent).toBe("Couldn't start a note. Try again."));
    act.load.mockRejectedValueOnce(new Error("busy"));
    root.querySelector<HTMLButtonElement>(".popout-row")!.click();
    await vi.waitFor(() => expect(root.querySelector("[role=status]")!.textContent).toBe("Couldn't open that note. Try again."));
    expect(rows().length).toBe(2);
  });

  it("says an empty note has nothing written yet", async () => {
    kept.c = note("c", "");
    const pop = mountPopout(root, act);
    await pop.list();
    await vi.waitFor(() => expect(rows().length).toBe(3));
    const empty = [...root.querySelectorAll(".popout-row")].find((r) => r.querySelector("strong")!.textContent === "New note")!;
    expect(empty.querySelector(".popout-row-preview")!.textContent).toBe("Nothing written yet");
  });

  it("tells screen readers which notes are pinned", async () => {
    kept.a = note("a", "# Plan", { pinned: true });
    const pop = mountPopout(root, act);
    await pop.list();
    await vi.waitFor(() => expect(rows().length).toBe(2));
    expect(root.querySelector(".popout-row.pinned")!.textContent).toContain(", pinned");
  });

  it("says what to do with no notes", async () => {
    kept = {};
    const pop = mountPopout(root, act);
    await pop.list();
    await vi.waitFor(() => expect(root.querySelector(".popout-list")!.textContent).toContain("No notes yet."));
  });

  it("reads the list again when a note changes elsewhere", async () => {
    const pop = mountPopout(root, act);
    await pop.list();
    await vi.waitFor(() => expect(rows().length).toBe(2));
    kept.c = note("c", "Ideas");
    await pop.changed({ id: "c", from: "kairo", gone: false });
    await vi.waitFor(() => expect(rows()).toContain("Ideas"));
  });

  it("shows the note on its paper, with the Paper choice in its bar", async () => {
    kept.a = { ...kept.a, paper: "grid" };
    const pop = mountPopout(root, act);
    await pop.show("a");
    expect(root.querySelector<HTMLElement>(".popout-body")!.dataset.paper).toBe("grid");
    const pick = root.querySelector<HTMLSelectElement>(".popout-bar .note-paper select")!;
    pick.value = "blank";
    pick.dispatchEvent(new Event("change"));
    expect(act.setPaper).toHaveBeenCalledWith("a", "blank");
  });
});

describe("a note's style in the pop-out", () => {
  it("shows the note in its style, with the Style choice after Paper in its bar", async () => {
    kept.a = { ...kept.a, font: "serif", size: "large", tint: "rose" };
    const pop = mountPopout(root, act);
    await pop.show("a");
    const body = root.querySelector<HTMLElement>(".popout-body")!;
    expect([body.dataset.font, body.dataset.size, body.dataset.tint]).toEqual(["serif", "large", "rose"]);
    const kids = [...root.querySelector(".popout-bar")!.children].map((c) => c.className);
    expect(kids.indexOf("note-style")).toBe(kids.indexOf("note-paper") + 1);
    root.querySelector<HTMLButtonElement>(".note-style-button")!.click();
    const size = root.querySelector<HTMLSelectElement>('select[aria-label="Text size"]')!;
    size.value = "small";
    size.dispatchEvent(new Event("change", { bubbles: true }));
    expect(act.setStyle).toHaveBeenCalledWith("a", { font: "serif", size: "small", tint: "rose" });
  });
});

describe("deleting in the pop-out", () => {
  it("deletes the note shown, saving it first, out of sight everywhere until Undo brings it back", async () => {
    const pop = mountPopout(root, act);
    await pop.show("a");
    type("# Plan\nmore");
    root.querySelector<HTMLButtonElement>('[data-tool="delete"]')!.click();
    await vi.waitFor(() => expect(rows()).toEqual(["Shopping"]));
    expect(act.save).toHaveBeenCalledWith("a", "# Plan\nmore");
    expect(act.hide).toHaveBeenCalledWith("a", true);
    expect(act.remove).not.toHaveBeenCalled();
    expect(root.querySelector(".popout-undo")!.textContent).toBe("Deleted “Plan” · Undo");
    root.querySelector<HTMLButtonElement>(".popout-undo button")!.click();
    await vi.waitFor(() => expect(textIn(root)).toBe("# Plan\nmore"));
    expect(act.hide).toHaveBeenLastCalledWith("a", false);
  });

  it("deletes from the list with its bin or the Delete key, for good when the window closes", async () => {
    const pop = mountPopout(root, act);
    await pop.list();
    await vi.waitFor(() => expect(rows()).toEqual(["Plan", "Shopping"]));
    root.querySelector<HTMLButtonElement>('[data-note="b"] ~ .popout-row-delete')!.click();
    await vi.waitFor(() => expect(rows()).toEqual(["Plan"]));
    const row = root.querySelector<HTMLButtonElement>('.popout-row[data-note="a"]')!;
    row.focus();
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    await vi.waitFor(() => expect(rows()).toEqual([]));
    expect(root.querySelector(".popout-undo")!.textContent).toContain("and 1 more");
    pop.finishDelete();
    expect(act.remove).toHaveBeenCalledWith("a");
    expect(act.remove).toHaveBeenCalledWith("b");
  });

  it("keeps the note when it can't be put out of sight", async () => {
    act.hide.mockRejectedValueOnce(new Error("busy"));
    const pop = mountPopout(root, act);
    await pop.show("a");
    root.querySelector<HTMLButtonElement>('[data-tool="delete"]')!.click();
    await vi.waitFor(() => expect(textIn(root)).toBe("# Plan\n- [ ] intro"));
    await vi.waitFor(() => expect(root.querySelector(".popout-status")!.textContent).toBe("Couldn't delete it. Try again."));
    expect(root.querySelector(".popout-list")).toBeNull();
  });
});
