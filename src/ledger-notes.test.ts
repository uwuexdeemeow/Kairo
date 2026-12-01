import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "./api";
import { editedText, mountNotes, notePreview, retitle, wordCount, type NotesActions } from "./ledger-notes";
import { NO_PICTURES, selectIn, textIn, typeIn, viewIn } from "./note-test-helpers";

const NOW = new Date(2026, 10, 3, 15, 0).getTime();
const note = (id: string, body: string, extra: Partial<Note> = {}): Note => ({
  id,
  title: body.split("\n")[0].replace(/^#+\s*/, "") || "New note",
  body,
  createdMs: NOW,
  editedMs: NOW,
  pinned: false,
  paper: "lined",
  font: "mono",
  size: "medium",
  tint: "usual",
  tasks: [],
  ...extra,
});

let root: HTMLElement;
let notes: Note[];
let act: { [K in Exclude<keyof NotesActions, "pictures" | "addPicture" | "clipboardPicture">]: ReturnType<typeof vi.fn> } & Pick<NotesActions, "pictures" | "addPicture" | "clipboardPicture">;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  document.body.innerHTML = `<div id="root"></div>`;
  root = document.getElementById("root")!;
  notes = [note("a", "# Plan\nintro", { pinned: true, tasks: [["t1", "Essay"], ["t2", "Talk"]] }), note("b", "Shopping")];
  act = {
    search: vi.fn(async (q: string) => notes.filter((n) => n.body.toLowerCase().includes(q.toLowerCase()))),
    create: vi.fn(async () => note("new", "")),
    save: vi.fn(async (id: string, body: string) => note(id, body)),
    pin: vi.fn(async () => {}),
    setPaper: vi.fn(async () => {}),
    setStyle: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    hide: vi.fn(async () => {}),
    openTask: vi.fn(),
    popOut: vi.fn(),
    syncSoon: vi.fn(),
    ...NO_PICTURES,
  };
});

afterEach(() => vi.useRealTimers());

const rows = () => [...root.querySelectorAll(".note-row")].map((r) => r.querySelector(".note-row-title")!.textContent);
const settle = () => vi.waitFor(() => expect(act.search).toHaveBeenCalled());

describe("when a note was edited", () => {
  it("reads as a time today, Yesterday, or a date", () => {
    expect(editedText(new Date(2026, 10, 3, 9, 14).getTime(), NOW)).toMatch(/^0?9:14/);
    expect(editedText(new Date(2026, 10, 2, 22, 0).getTime(), NOW)).toBe("Yesterday");
    expect(editedText(new Date(2026, 9, 28).getTime(), NOW)).toBe("28 Oct");
  });
});

describe("the notes list", () => {
  it("lists notes as the search gives them, with attached tasks counted", async () => {
    mountNotes(root, act, () => NOW);
    await settle();
    await vi.waitFor(() => expect(rows()).toEqual(["Plan", "Shopping"]));
    expect(root.querySelector('[data-note="a"] .note-row-meta')!.textContent).toContain("2 tasks");
    expect(root.querySelector('[data-note="a"].pinned')).not.toBeNull();
  });

  it("says what to write with no notes", async () => {
    notes = [];
    mountNotes(root, act, () => NOW);
    await vi.waitFor(() => expect(root.querySelector(".notes-empty")!.textContent).toBe("Write anything: plans, lists, things to remember."));
    expect(root.querySelector(".notes-empty-art .logo-ledger")).not.toBeNull();
  });

  it("says when pinning or starting a note didn't work", async () => {
    const view = mountNotes(root, act, () => NOW);
    await settle();
    await view.open("a");
    act.pin.mockRejectedValueOnce("database is locked");
    root.querySelector<HTMLButtonElement>(".note-pin")!.click();
    await vi.waitFor(() => expect(root.querySelector(".notes-status")!.textContent).toBe("Couldn't unpin it. Try again in a moment."));
    act.create.mockRejectedValueOnce("database is locked");
    await view.create();
    expect(root.querySelector(".notes-status")!.textContent).toBe("Couldn't start a note. Try again in a moment.");
  });

  it("makes each note a button, with Rename beside it rather than inside", async () => {
    mountNotes(root, act, () => NOW);
    await settle();
    await vi.waitFor(() => expect(rows().length).toBe(2));
    const item = root.querySelector('[data-note="a"]')!;
    expect(item.getAttribute("role")).toBe("listitem");
    expect(item.hasAttribute("tabindex")).toBe(false);
    const opener = item.querySelector("button.note-row-open")!;
    expect(opener.getAttribute("aria-label")).toBe("Plan");
    expect(opener.querySelector("button")).toBeNull();
  });

  it("searches as you type", async () => {
    mountNotes(root, act, () => NOW);
    await settle();
    const search = root.querySelector<HTMLInputElement>(".notes-search")!;
    search.value = "shop";
    search.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(rows()).toEqual(["Shopping"]));
    expect(act.search).toHaveBeenLastCalledWith("shop");
  });

  it("pops out the list of notes", async () => {
    mountNotes(root, act, () => NOW);
    await settle();
    root.querySelector<HTMLButtonElement>(".notes-pop-out")!.click();
    expect(act.popOut).toHaveBeenCalledWith();
  });

  it("makes a new note and opens it", async () => {
    mountNotes(root, act, () => NOW);
    await settle();
    root.querySelector<HTMLButtonElement>(".notes-new")!.click();
    await vi.waitFor(() => expect(root.querySelector(".note-pane .cm-content")).not.toBeNull());
    expect(act.create).toHaveBeenCalled();
  });
});

describe("with no note open", () => {
  const cards = () => [...root.querySelectorAll(".note-pane .notes-recent-card strong")].map((c) => c.textContent);

  // More than the list shows at a glance, so the pane offers the latest.
  const many = () => [
    note("a", "# Old\nfirst", { editedMs: NOW - 4000 }),
    note("b", "# Newest\nsecond", { editedMs: NOW }),
    note("c", "# Middle\nthird", { editedMs: NOW - 2000 }),
    note("d", "# Older\nfourth", { editedMs: NOW - 3000 }),
    note("e", "# Oldest\nfifth", { editedMs: NOW - 5000 }),
    note("f", "# Ancient\nsixth", { editedMs: NOW - 6000 }),
  ];

  it("offers the three notes edited last, newest first", async () => {
    notes = many();
    mountNotes(root, act, () => NOW);
    await vi.waitFor(() => expect(cards()).toEqual(["Newest", "Middle", "Older"]));
    expect(root.querySelector(".note-pane")!.textContent).toContain("Pick up where you left off");
    expect(root.querySelector('.notes-recent-card[data-note="b"] .notes-recent-preview')!.textContent).toBe("second");
  });

  it("with a few notes, which the list shows, offers no cards, only the tips", async () => {
    mountNotes(root, act, () => NOW);
    await settle();
    await vi.waitFor(() => expect(root.querySelector(".note-pane .notes-recent-tip")).not.toBeNull());
    expect(cards()).toEqual([]);
  });

  it("opens a note from its card", async () => {
    notes = many();
    mountNotes(root, act, () => NOW);
    await settle();
    await vi.waitFor(() => expect(cards().length).toBe(3));
    root.querySelector<HTMLButtonElement>('.notes-recent-card[data-note="b"]')!.click();
    await vi.waitFor(() => expect(textIn(root)).toBe("# Newest\nsecond"));
    expect(root.querySelector(".notes-recent")).toBeNull();
  });

  it("comes back when the note is put away, with one New note, the list's", async () => {
    const view = mountNotes(root, act, () => NOW);
    await settle();
    await view.open("a");
    root.querySelector<HTMLButtonElement>(".note-back")!.click();
    await vi.waitFor(() => expect(root.querySelector(".note-pane .notes-recent")).not.toBeNull());
    expect(root.querySelectorAll(".notes-new, .notes-recent-new").length).toBe(1);
    await view.create();
    expect(act.create).toHaveBeenCalled();
    await vi.waitFor(() => expect(root.querySelector(".note-pane .cm-content")).not.toBeNull());
  });

  it("with no notes at all, shows the book and how to start one", async () => {
    notes = [];
    mountNotes(root, act, () => NOW);
    await vi.waitFor(() => expect(root.querySelector(".note-pane .logo-ledger")).not.toBeNull());
    expect(root.querySelector(".note-pane .notes-recent-tip")!.textContent).toContain("Ctrl+N starts a note");
    expect(root.querySelector(".note-pane .notes-recent-card")).toBeNull();
  });
});

describe("the notes as cards", () => {
  it("previews the text after the title, without its marks", () => {
    expect(notePreview("# Essay plan\n\n- [x] pick a topic\n- [ ] **outline** the `three` parts")).toBe("pick a topic · outline the three parts");
    expect(notePreview("Shopping")).toBe("");
    expect(notePreview("\n\nTitle\n[the brief](https://x.y) and *more*")).toBe("the brief and more");
  });

  it("previews a picture as the word Picture, and a title skips lines that are only pictures", () => {
    expect(notePreview("T\n![a](picture:0123456789abcdef)")).toBe("Picture");
    expect(notePreview("![a](picture:0123456789abcdef)\nPlan\nthe text")).toBe("the text");
    expect(notePreview("Plan\nsee ![a b](picture:0123456789abcdef) here")).toBe("see Picture here");
    // Other addresses are the links they always were.
    expect(notePreview("T\n![a](https://x.y/a.png)")).toBe("!a");
  });

  it("counts no words for a picture line", () => {
    expect(wordCount("Plan\n![two words](picture:0123456789abcdef)\nmore")).toBe(2);
  });

  it("counts words", () => {
    expect(wordCount("# Plan\n- [ ] two words")).toBe(3);
    expect(wordCount("   ")).toBe(0);
  });

  it("shows each note's preview", async () => {
    mountNotes(root, act, () => NOW);
    await settle();
    await vi.waitFor(() => expect(root.querySelector('[data-note="a"] .note-row-preview')!.textContent).toBe("intro"));
  });
});

describe("the open note's sheet", () => {
  async function opened() {
    const view = mountNotes(root, act, () => NOW);
    await settle();
    await view.open("a");
  }

  it("makes the selection bold or italic, and adds a checkbox, from its toolbar", async () => {
    await opened();
    selectIn(root, 9, 12);
    root.querySelector<HTMLButtonElement>('.note-tool[data-tool="bold"]')!.click();
    expect(textIn(root)).toBe("# Plan\nin**tro**");
    root.querySelector<HTMLButtonElement>('.note-tool[data-tool="box"]')!.click();
    expect(textIn(root)!.split("\n")[1]).toBe("- [ ] in**tro**");
  });

  it("says when it's saving and saved, and how many words", async () => {
    await opened();
    const foot = () => root.querySelector(".note-foot")!.textContent;
    expect(foot()).toContain("Saved");
    expect(foot()).toContain("2 words");
    typeIn(root, "# Plan\nintro and more");
    // Nothing said while it is going well, and the count follows the text.
    expect(foot()).not.toContain("Saved");
    expect(foot()).not.toContain("Saving");
    expect(foot()).toContain("4 words");
    vi.advanceTimersByTime(500);
    await vi.waitFor(() => expect(foot()).toContain("Saved"));
  });

  it("goes back to the list from ← Notes", async () => {
    await opened();
    expect(root.querySelector(".notes")!.classList.contains("reading")).toBe(true);
    root.querySelector<HTMLButtonElement>(".note-back")!.click();
    await vi.waitFor(() => expect(root.querySelector(".note-pane .cm-content")).toBeNull());
    expect(root.querySelector(".notes")!.classList.contains("reading")).toBe(false);
  });
});

describe("renaming a note", () => {
  it("changes its first line with text, keeping its #s", () => {
    expect(retitle("# Essay plan\nintro", "Essay")).toBe("# Essay\nintro");
    expect(retitle("Shopping\nmilk", "Groceries")).toBe("Groceries\nmilk");
    expect(retitle("\n\nlater\nx", "Now")).toBe("\n\nNow\nx");
    expect(retitle("", "New")).toBe("New");
    expect(retitle("##   Deep", "Deeper")).toBe("##   Deeper");
  });

  it("leaves a picture's line alone and renames the first line with words", () => {
    const pic = "![shot](picture:0123456789abcdef)";
    expect(retitle(`${pic}
Bug report`, "Bug 42")).toBe(`${pic}
Bug 42`);
    expect(retitle(`
${pic} ${pic}

# Plan
x`, "Task")).toBe(`
${pic} ${pic}

# Task
x`);
  });

  it("puts the title above a note that is only pictures", () => {
    const pic = "![shot](picture:0123456789abcdef)";
    expect(retitle(pic, "Shots")).toBe(`Shots
${pic}`);
    expect(retitle(`${pic}

${pic}`, "Shots")).toBe(`Shots
${pic}

${pic}`);
    expect(retitle(`# ${pic}`, "Shots")).toBe(`Shots
# ${pic}`);
  });

  it("keeps the pictures of a line that has words too", () => {
    const pic = "![shot](picture:0123456789abcdef)";
    expect(retitle(`${pic} caption
more`, "Named")).toBe(`${pic} Named
more`);
    expect(retitle(`## look ${pic} here`, "Named")).toBe(`## ${pic} Named`);
  });

  it("renames from the list's bubble", async () => {
    const view = mountNotes(root, act, () => NOW);
    await settle();
    await vi.waitFor(() => expect(rows()).toEqual(["Plan", "Shopping"]));
    root.querySelector<HTMLButtonElement>('[data-note="b"] .rename-bubble')!.click();
    const field = root.querySelector<HTMLInputElement>('[data-note="b"] .note-rename')!;
    expect(field.value).toBe("Shopping");
    field.value = "Groceries";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(act.save).toHaveBeenCalledWith("b", "Groceries"));
    await vi.waitFor(() => expect(rows()).toEqual(["Plan", "Groceries"]));
    // An open note's editor shows the new name too.
    await view.open("a");
    root.querySelector<HTMLButtonElement>('[data-note="a"] .rename-bubble')!.click();
    const open = root.querySelector<HTMLInputElement>('[data-note="a"] .note-rename')!;
    open.value = "Outline";
    open.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(textIn(root)).toBe("# Outline\nintro"));
  });

  it("is one Tab stop: the arrows move along it, F2 renames", async () => {
    mountNotes(root, act, () => NOW);
    await settle();
    await vi.waitFor(() => expect(rows()).toEqual(["Plan", "Shopping"]));
    const opener = (id: string) => root.querySelector<HTMLButtonElement>(`[data-note="${id}"] .note-row-open`)!;
    const stops = [...root.querySelectorAll<HTMLElement>(".notes-list button")].filter((b) => b.tabIndex === 0);
    expect(stops).toEqual([opener("a")]);
    opener("a").focus();
    opener("a").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(opener("b"));
    expect(opener("a").tabIndex).toBe(-1);
    opener("b").dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }));
    expect(root.querySelector<HTMLInputElement>('[data-note="b"] .note-rename')!.value).toBe("Shopping");
  });

  it("deletes the note the keyboard is on with Delete, the keyboard moving to the next", async () => {
    mountNotes(root, act, () => NOW);
    await settle();
    await vi.waitFor(() => expect(rows()).toEqual(["Plan", "Shopping"]));
    const a = root.querySelector<HTMLButtonElement>('[data-note="a"] .note-row-open')!;
    a.focus();
    a.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(rows()).toEqual(["Shopping"]));
    expect(root.querySelector(".notes-undo")!.textContent).toBe("Deleted “Plan” · Undo");
    expect(document.activeElement).toBe(root.querySelector('[data-note="b"] .note-row-open'));
    expect(act.remove).not.toHaveBeenCalled();
  });
});

describe("an open note", () => {
  async function opened() {
    const view = mountNotes(root, act, () => NOW);
    await settle();
    await view.open("a");
    return { view };
  }

  it("shows its text and the tasks it's attached to", async () => {
    await opened();
    expect(textIn(root)).toBe("# Plan\nintro");
    const links = [...root.querySelectorAll<HTMLButtonElement>(".note-tasks button")];
    expect(links.map((l) => l.textContent)).toEqual(["Essay", "Talk"]);
    links[1].click();
    expect(act.openTask).toHaveBeenCalledWith("t2");
  });

  it("saves half a second after typing stops, and asks for a sync after 30", async () => {
    await opened();
    typeIn(root, "# Plan\nintro more");
    vi.advanceTimersByTime(400);
    expect(act.save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(act.save).toHaveBeenCalledWith("a", "# Plan\nintro more");
    vi.advanceTimersByTime(29_000);
    expect(act.syncSoon).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(act.syncSoon).toHaveBeenCalledTimes(1);
  });

  it("saves at once when another note is opened", async () => {
    const { view } = await opened();
    typeIn(root, "changed");
    await view.open("b");
    expect(act.save).toHaveBeenCalledWith("a", "changed");
  });

  it("keeps a note open, typing and all, while its save is failing", async () => {
    const { view } = await opened();
    act.save.mockRejectedValue("database is locked");
    typeIn(root, "# Plan\nwords not kept yet");
    await view.open("b");
    // Still on the first note, its typing still there, rather than put away with it lost.
    expect(textIn(root)).toBe("# Plan\nwords not kept yet");
    expect(root.querySelector(".note-foot")!.textContent).toContain("Not saved yet");
  });

  it("pops out into a window of its own, saving first", async () => {
    await opened();
    typeIn(root, "# Plan\nlast words");
    root.querySelector<HTMLButtonElement>(".note-pop-out")!.click();
    await vi.waitFor(() => expect(act.popOut).toHaveBeenCalledWith("a"));
    expect(act.save).toHaveBeenCalledWith("a", "# Plan\nlast words");
  });

  it("takes a change made in the pop-out when nothing is unsaved, keeping the caret", async () => {
    const { view } = await opened();
    selectIn(root, 3);
    notes[0] = note("a", "# Plan\nintro, from the pop-out", { pinned: true });
    await view.refresh();
    expect(textIn(root)).toBe("# Plan\nintro, from the pop-out");
    expect(viewIn(root)!.state.selection.main.from).toBe(3);
  });

  it("pins and unpins", async () => {
    await opened();
    const pin = root.querySelector<HTMLButtonElement>(".note-pin")!;
    expect(pin.textContent).toBe("Unpin");
    pin.click();
    expect(act.pin).toHaveBeenCalledWith("a", false);
  });

  it("deletes at once, and Undo brings the note back", async () => {
    await opened();
    root.querySelector<HTMLButtonElement>(".note-delete")!.click();
    await vi.waitFor(() => expect(root.querySelector(".notes-undo")!.textContent).toBe("Deleted “Plan” · Undo"));
    // Gone from sight, but not deleted yet: no question asked, and the note can come back.
    expect(root.querySelector(".note-confirm")).toBeNull();
    expect(rows()).toEqual(["Shopping"]);
    expect(act.remove).not.toHaveBeenCalled();
    // The keyboard is on the note beside it, ready for the next; the line says what went.
    expect(document.activeElement).toBe(root.querySelector('[data-note="b"] .note-row-open'));
    // Out of the pop-out's sight at once too.
    expect(act.hide).toHaveBeenCalledWith("a", true);
    root.querySelector<HTMLButtonElement>(".notes-undo button")!.click();
    await vi.waitFor(() => expect(textIn(root)).toBe("# Plan\nintro"));
    expect(act.hide).toHaveBeenLastCalledWith("a", false);
    expect(act.remove).not.toHaveBeenCalled();
  });

  it("puts away a note deleted in the pop-out, whatever the search", async () => {
    const { view } = await opened();
    root.querySelector<HTMLInputElement>(".notes-search")!.value = "zzz";
    notes.splice(0, 1);
    await view.gone("a");
    expect(root.querySelector(".note-pane .cm-content")).toBeNull();
  });

  it("keeps several deletes waiting, and deletes them for good on leaving Notes", async () => {
    const view = mountNotes(root, act, () => NOW);
    await settle();
    await view.open("a");
    root.querySelector<HTMLButtonElement>(".note-delete")!.click();
    await vi.waitFor(() => expect(rows()).toEqual(["Shopping"]));
    await view.open("b");
    root.querySelector<HTMLButtonElement>(".note-delete")!.click();
    await vi.waitFor(() => expect(root.querySelector(".notes-undo")!.textContent).toContain("and 1 more"));
    expect(act.remove).not.toHaveBeenCalled();
    view.finishDelete();
    expect(act.remove).toHaveBeenCalledWith("a");
    expect(act.remove).toHaveBeenCalledWith("b");
  });

  it("takes a newer text from elsewhere unless typing", async () => {
    const { view } = await opened();
    notes[0] = note("a", "# Plan\nfrom the laptop", { pinned: true });
    await view.refresh();
    expect(textIn(root)).toBe("# Plan\nfrom the laptop");
    typeIn(root, "mine");
    notes[0] = note("a", "# Plan\nagain", { pinned: true });
    await view.refresh();
    expect(textIn(root)).toBe("mine");
  });

  it("says when a note is at its limit", async () => {
    await opened();
    typeIn(root, "x".repeat(100_000));
    expect(root.querySelector(".note-limit")!.textContent).toBe("This note is at its limit.");
  });

  it("has the Style choice after Paper in the note's bar, and keeps what's chosen", async () => {
    const view = mountNotes(root, act, () => NOW);
    await settle();
    await view.open("a");
    const bar = root.querySelector(".note-top-write")!;
    const kids = [...bar.children].map((c) => c.className);
    expect(kids.indexOf("note-style")).toBe(kids.indexOf("note-paper") + 1);
    bar.querySelector<HTMLButtonElement>(".note-style-button")!.click();
    const tint = bar.querySelector<HTMLSelectElement>('select[aria-label="Paper colour"]')!;
    tint.value = "sky";
    tint.dispatchEvent(new Event("change", { bubbles: true }));
    expect(act.setStyle).toHaveBeenCalledWith("a", { font: "mono", size: "medium", tint: "sky" });
    expect(root.querySelector<HTMLElement>(".note-editor")!.closest<HTMLElement>("[data-tint]")!.dataset.tint).toBe("sky");
  });
});
