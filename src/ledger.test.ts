import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import page from "../ledger.html?raw";

// Ledger's page as it opens: the Notes view, with the editor it brings, loads only when wanted.

const note = { id: "a", title: "Plan", body: "Plan", createdMs: 0, editedMs: 0, pinned: false, paper: "lined", font: "mono", size: "medium", tint: "usual", tasks: [] };
const notes = vi.hoisted(() => ({ loaded: 0, mounted: 0 }));
// What the page asks Kairo for; anything not named here answers with nothing.
const answers = vi.hoisted(() => ({ calls: {} as Record<string, ReturnType<typeof vi.fn>>, asked: null as string | null }));
vi.mock("./api", () => ({
  api: new Proxy({} as Record<string, unknown>, {
    get: (_, name: string) =>
      (answers.calls[name] ??= vi.fn(async () => {
        if (name === "tasks" || name === "notes") return name === "notes" ? [note] : [];
        if (name === "newNote") return { ...note, id: "new", title: "", body: "" };
        if (name === "takeLedgerOpen") return answers.asked;
        return null;
      })),
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
// The dropdowns have tests of their own, and hook the page's setters once for good.
vi.mock("./dropdown", () => ({ useDropdowns: () => {}, shownControl: (el: HTMLElement) => el }));
vi.mock("./ledger-notes", async (original) => {
  notes.loaded++;
  const real = await original<typeof import("./ledger-notes")>();
  return {
    ...real,
    mountNotes: (...args: Parameters<typeof real.mountNotes>) => {
      notes.mounted++;
      return real.mountNotes(...args);
    },
  };
});

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const settle = () => new Promise((r) => setTimeout(r, 30));

/// Ledger's page, started afresh: `asked` is where whoever opened it wants it.
async function open(asked: string | null = null) {
  answers.asked = asked;
  document.body.innerHTML = new DOMParser().parseFromString(page, "text/html").body.innerHTML;
  await import("./ledger");
  await settle();
}

// Each test starts Ledger afresh, so the one before stops listening.
const heard: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
afterEach(() => {
  for (const [target, type, listener] of heard.splice(0)) target.removeEventListener(type, listener);
  vi.restoreAllMocks();
});

beforeEach(() => {
  for (const target of [document, window] as EventTarget[]) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, "addEventListener").mockImplementation((type, listener, options) => {
      heard.push([target, type, listener!]);
      add(type, listener, options);
    });
  }
  vi.resetModules();
  notes.loaded = 0;
  notes.mounted = 0;
  answers.calls = {};
});

describe("Ledger opening", () => {
  it("leaves Notes unloaded until it's shown, then makes it once", async () => {
    await open();
    expect(notes.loaded).toBe(0);
    $("#tab-notes").click();
    $("#tab-tasks").click();
    $("#tab-notes").click();
    await vi.waitFor(() => expect(document.querySelector(".note-row, .notes-list")).not.toBeNull());
    await settle();
    expect(notes.mounted).toBe(1);
  });

  it("opens the note it was asked for, making the view once", async () => {
    await open("note:a");
    await vi.waitFor(() => expect(document.querySelector(".note-pane .cm-content")).not.toBeNull());
    expect($("#view-notes").hidden).toBe(false);
    expect(notes.mounted).toBe(1);
  });

  it("makes a new note asked for before Notes has loaded", async () => {
    await open();
    $("#tab-notes").click();
    // At once, while the view is still on its way.
    expect(notes.mounted).toBe(0);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "n", ctrlKey: true, bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(answers.calls.newNote).toHaveBeenCalledTimes(1));
    expect(notes.mounted).toBe(1);
  });
});
