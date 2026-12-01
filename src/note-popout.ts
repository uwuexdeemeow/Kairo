import type { Note, NoteStyle, Paper } from "./api";
import { notePreview } from "./ledger-notes";
import { noteTool, openNoteSession, type NoteSession, type PictureActions } from "./note-session";
import { glyph } from "./glyphs";
import { IS_MAC, h } from "./ui";
import { mountUndo } from "./undo";

/// A Ledger note popped out into a small window of its own, to keep in view beside other apps,
/// or the list of notes to pick one from or start a new one. Writing goes through the same
/// session as Ledger's (`note-session`); Ledger may have the same note open, so a change from
/// elsewhere is taken only while nothing typed here is waiting to be kept.

/// What the pop-out asks of the page around it.
export type PopoutActions = PictureActions & {
  /** null when there's no such note (any more). */
  load(id: string): Promise<Note | null>;
  /** Notes in order, those matching `query` when it isn't empty. */
  search(query: string): Promise<Note[]>;
  /** A new note, starting with `body` (empty, or a title to begin with). */
  create(body: string): Promise<Note>;
  /** null when the note was deleted elsewhere. */
  save(id: string, body: string): Promise<Note | null>;
  setPaper(id: string, paper: Paper): Promise<void>;
  setStyle(id: string, style: NoteStyle): Promise<void>;
  /** Puts a note deleted here out of every window's sight while its Undo waits; false brings it back. */
  hide(id: string, waiting: boolean): Promise<void>;
  /** Deletes a note for good. */
  remove(id: string): Promise<void>;
  setTitle(title: string): void;
  onTop(): Promise<boolean>;
  setOnTop(on: boolean): Promise<void>;
  openInLedger(id: string): void;
  /** Typing stopped a while ago: time to let combined computers have it. */
  syncSoon(): void;
};

/// A note changed in some window: its id, the window's label, and whether it was deleted.
export type NoteChange = { id: string; from: string; gone: boolean };

export type Popout = {
  /** Shows this note, keeping the one shown before; the list if it's gone. */
  show(id: string): Promise<void>;
  /** Shows the list of notes, keeping the one shown before. */
  list(): Promise<void>;
  /** A note changed somewhere. */
  changed(change: NoteChange): Promise<void>;
  /** Reads the note or the list again, as after a sync. */
  refresh(): Promise<void>;
  /** Saves what's typed now. */
  flush(): Promise<void>;
  /** Makes a delete waiting on its Undo final, as when the window closes. */
  finishDelete(): void;
};

/// This window's label, as changes made here are told back to it.
export const LABEL = "note";

export function mountPopout(root: HTMLElement, act: PopoutActions): Popout {
  let session: NoteSession | null = null;
  let listing = false;
  let asked = 0;
  /// The notes the list shows.
  let listed: Note[] = [];

  // Floating is the window's, whatever it shows.
  let onTop = true;
  const pin = noteTool("on-top", "Keep above other windows", glyph("float"), () => {
    onTop = !onTop;
    drawPin();
    void act.setOnTop(onTop);
  });
  // The same switch, by name, in the menu that holds the window's tools when it's narrow.
  const pinItem = h("button", { class: "popout-more-item", role: "menuitemcheckbox", "aria-checked": "true" }, glyph("float"), "Keep above other windows");
  pinItem.addEventListener("click", () => {
    pin.click();
    // Back on ⋯, where the keyboard was: the item it was on is gone with the menu.
    closeMore(true);
  });
  const drawPin = () => {
    pin.setAttribute("aria-pressed", String(onTop));
    pinItem.setAttribute("aria-checked", String(onTop));
    // The state in words too, not only a tint: "on" or "off" is what the pointer finds.
    pin.title = `Keep above other windows: ${onTop ? "on" : "off"}`;
  };
  drawPin();
  void act.onTop().then((on) => {
    onTop = on;
    drawPin();
  });

  const shell = h("div", { class: "popout" });
  // "Deleted “Plan” · Undo", floating over whichever view is shown, while a delete can be taken back.
  const undoLine = h("p", { class: "task-undo popout-undo", role: "status", hidden: "" });
  const undo = mountUndo(undoLine);
  root.replaceChildren(shell, undoLine);

  /// Deletes a note: out of sight in every window at once, Undo (or Ctrl+Z) bringing it back until
  /// this window closes. The note shown is saved first, so Undo brings back all of it.
  const removeNote = async (n: Note) => {
    const s = !listing && session?.note().id === n.id ? session : null;
    const shown = !!s;
    if (s) {
      if (!(await s.save())) return s.blocked();
      n = s.note();
    }
    // Where the keyboard goes: the note after it in the list, or the search.
    const all = rowButtons();
    const at = all.findIndex((b) => b.dataset.note === n.id);
    const next = (all[at + 1] ?? all[at - 1])?.dataset.note;
    try {
      await act.hide(n.id, true);
    } catch {
      // It stays where it is, the note shown still being written in.
      return void say("Couldn't delete it. Try again.");
    }
    if (s) {
      s.close();
      if (session === s) session = null;
    }
    const focusAfter = () => rowButtons().find((b) => b.dataset.note === next) ?? search;
    undo.offer({
      what: n.title,
      finish: () => void act.remove(n.id).catch(() => say("Couldn't delete it, so it's back in the list.")).then(() => (listing ? loadList() : undefined)),
      undo: () =>
        void act
          .hide(n.id, false)
          .catch(() => {})
          .then(() => (shown ? view.show(n.id) : listing ? loadList() : undefined)),
      focusAfter,
    });
    say("");
    if (shown) await view.list();
    else await loadList();
    focusAfter().focus();
  };

  /// Puts the note shown away, keeping what's typed: a note whose typing isn't kept yet stays,
  /// its footer saying so. Whether it was put away.
  const putAway = async (): Promise<boolean> => {
    if (!session) return true;
    const s = session;
    if (!(await s.save())) {
      s.blocked();
      return false;
    }
    s.close();
    if (session === s) session = null;
    return true;
  };

  // ---------- one note ----------

  const drawNote = (n: Note) => {
    listing = false;
    act.setTitle(n.title);
    const box = h("div", { class: "popout-body" });
    const s = openNoteSession(box, n, act, {
      kept: (kept) => act.setTitle(kept.title),
      gone: () => void view.list(),
    });
    session = s;
    const back = noteTool("list", "All notes", glyph("list"), () => void view.list());
    const openLedger = async () => {
      if (await s.save()) act.openInLedger(s.note().id);
      else s.blocked();
    };
    const ledger = noteTool("ledger", "Open in Ledger", glyph("open"), () => void openLedger());
    const ledgerItem = h("button", { class: "popout-more-item", role: "menuitem" }, glyph("open"), "Open in Ledger");
    ledgerItem.addEventListener("click", () => {
      closeMore();
      // The note keeps the keyboard; Ledger opens beside it.
      s.editor.focus();
      void openLedger();
    });
    const del = noteTool("delete", "Delete note", glyph("trash"), () => void removeNote(s.note()));
    const delItem = h("button", { class: "popout-more-item popout-more-delete", role: "menuitem" }, glyph("trash"), "Delete note");
    delItem.addEventListener("click", () => {
      closeMore();
      void removeNote(s.note());
    });
    moreMenu.replaceChildren(pinItem, ledgerItem, delItem);
    // The note's own tools together, paper and style with them; the window's apart at the end, folded into
    // ⋯ when the window is narrow (and Paper and Style on a second row, when even that is too
    // narrow for one).
    shell.replaceChildren(
      h("div", { class: "popout-bar note-bar" }, back, s.tools(), h("span", { class: "note-bar-break", "aria-hidden": "true" }), s.paper, s.style, h("span", { class: "popout-window-tools" }, pin, ledger, h("span", { class: "popout-tool-sep", "aria-hidden": "true" }), del), h("span", { class: "popout-more" }, more, moreMenu)),
      status,
      box,
      s.foot,
    );
    s.editor.focus();
  };

  // ---------- ⋯, the window's tools when it's narrow ----------

  const moreMenu = h("div", { class: "popout-more-menu", id: "popout-more-menu", role: "menu", "aria-label": "Window options", hidden: "" });
  const closeMore = (focus = false) => {
    moreMenu.hidden = true;
    more.setAttribute("aria-expanded", "false");
    if (focus) more.focus();
  };
  const more = noteTool("more", "Window options", glyph("more"), () => {
    const open = moreMenu.hidden;
    moreMenu.hidden = !open;
    more.setAttribute("aria-expanded", String(open));
    if (open) moreMenu.querySelector<HTMLButtonElement>("button")?.focus();
  });
  more.setAttribute("aria-expanded", "false");
  more.setAttribute("aria-controls", "popout-more-menu");
  more.setAttribute("aria-haspopup", "menu");
  // The down arrow opens it, as on a menu button.
  more.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" || !moreMenu.hidden) return;
    e.preventDefault();
    more.click();
  });
  moreMenu.addEventListener("keydown", (e) => {
    // The arrows go from item to item, as the dropdowns' do; Home and End to either end.
    const items = [...moreMenu.querySelectorAll<HTMLButtonElement>("button")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const to = ({ ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 } as Record<string, number>)[e.key];
    if (to !== undefined && items.length) {
      e.preventDefault();
      items[(to + items.length) % items.length].focus();
      return;
    }
    if (e.key !== "Escape") return;
    // Esc closes the menu here, rather than going back to the list.
    e.preventDefault();
    e.stopPropagation();
    closeMore(true);
  });
  // Tabbing away closes it too, rather than leaving it open over the note.
  moreMenu.addEventListener("focusout", (e) => {
    const next = e.relatedTarget as Node | null;
    if (!moreMenu.hidden && next && !moreMenu.contains(next) && next !== more) closeMore();
  });
  document.addEventListener("pointerdown", (e) => {
    if (!moreMenu.hidden && !(e.target as Element).closest?.(".popout-more")) closeMore();
  });

  // ---------- the list ----------

  const search = h("input", { class: "filter popout-search", type: "search", placeholder: "Search notes", "aria-label": "Search notes", autocomplete: "off" }) as HTMLInputElement;
  const rows = h("div", { class: "popout-list", role: "list" });
  const newNote = h("button", { class: "btn primary popout-new", "aria-keyshortcuts": `${IS_MAC ? "Meta" : "Control"}+N` }, "+ New");
  // What went wrong last, said under the bar until the next try.
  const status = h("p", { class: "popout-status", role: "status" });
  const say = (text: string) => (status.textContent = text);
  // How many notes a search found, read aloud as it's typed; the list itself changes silently.
  const count = h("p", { class: "sr-only", role: "status" });

  /// A new note, opened ready to type: what's searched for becomes its title.
  const startNote = async () => {
    if (!(await putAway())) return;
    const title = listing ? search.value.trim() : "";
    try {
      const n = await act.create(title ? `${title}\n` : "");
      search.value = "";
      say("");
      drawNote(n);
    } catch {
      if (!listing) await view.list();
      say("Couldn't start a note. Try again.");
    }
  };
  newNote.addEventListener("click", () => void startNote());
  search.addEventListener("input", () => void loadList());

  // The keyboard way through the list: Enter opens the top match, the arrows move between notes.
  const rowButtons = () => [...rows.querySelectorAll<HTMLButtonElement>(".popout-row")];
  search.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      rowButtons()[0]?.click();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      rowButtons()[0]?.focus();
    }
  });
  rows.addEventListener("keydown", (e) => {
    const all = rowButtons();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    if (e.key === "Delete") {
      e.preventDefault();
      const n = listed.find((x) => x.id === all[at].dataset.note);
      return void (n && removeNote(n));
    }
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (to < 0) search.focus();
    else all[Math.min(to, all.length - 1)].focus();
  });
  // Esc in a note goes back to the list; Ctrl+N (Command+N) starts a note from either.
  root.addEventListener("keydown", (e) => {
    if (e.defaultPrevented) return;
    if (e.key === "Escape" && !listing && session) {
      e.preventDefault();
      void view.list();
    } else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      void startNote();
    }
  });

  const loadList = async () => {
    const mine = ++asked;
    let found: Note[];
    try {
      found = await act.search(search.value.trim());
    } catch {
      if (mine !== asked || !listing) return;
      const again = h("button", { class: "link-btn" }, "Try again");
      again.addEventListener("click", () => void loadList());
      rows.replaceChildren(h("p", { class: "muted popout-empty" }, "Couldn't read your notes. ", again));
      return;
    }
    // Only the latest answer, should an earlier search finish after it; and only while listing.
    if (mine !== asked || !listing) return;
    listed = found;
    count.textContent = search.value.trim() ? (found.length ? `${found.length} ${found.length === 1 ? "note" : "notes"}` : "No notes match") : "";
    if (!found.length) {
      const q = search.value.trim();
      rows.replaceChildren(h("p", { class: "muted popout-empty" }, q ? `No notes match. + New starts one called “${q}”.` : "No notes yet. + New starts one."));
      return;
    }
    rows.replaceChildren(
      ...found.map((n) => {
        // Under the title, its text; an empty note says so, so several aren't the same "New note".
        const under = notePreview(n.body) || (n.body.trim() ? "" : "Nothing written yet");
        // A button inside each list item, so it's still said to be one that can be pressed.
        const row = h(
          "button",
          { class: `popout-row${n.pinned ? " pinned" : ""}`, "data-note": n.id },
          h("strong", {}, n.title),
          // The ribbon is drawn; screen readers are told.
          ...(n.pinned ? [h("span", { class: "sr-only" }, ", pinned")] : []),
          ...(under ? [h("span", { class: "popout-row-preview muted" }, under)] : []),
        );
        row.setAttribute("aria-keyshortcuts", "Delete");
        row.addEventListener("click", () => void view.show(n.id));
        // Hovering shows a bin to delete it where it is; the keyboard uses Delete instead, so
        // it's no Tab stop of its own.
        const bin = h("button", { class: "popout-row-delete", title: `Delete “${n.title}”`, "aria-label": `Delete “${n.title}”`, tabindex: "-1" }, glyph("trash"));
        bin.addEventListener("click", () => void removeNote(n));
        return h("div", { role: "listitem", class: "popout-item" }, row, bin);
      }),
    );
  };

  const view: Popout = {
    show: async (id) => {
      if (!(await putAway())) return;
      let n: Note | null;
      try {
        n = await act.load(id);
      } catch {
        await view.list();
        say("Couldn't open that note. Try again.");
        return;
      }
      if (!n) return view.list();
      say("");
      drawNote(n);
    },
    list: async () => {
      if (!(await putAway())) return;
      listing = true;
      act.setTitle("Notes");
      shell.replaceChildren(h("div", { class: "popout-bar" }, search, newNote, h("span", { class: "popout-window-tools" }, pin)), status, count, rows);
      await loadList();
      search.focus();
    },
    changed: async (c) => {
      if (c.from === LABEL) return;
      if (listing) return loadList();
      if (!session || c.id !== session.note().id) return;
      if (c.gone) {
        session.close();
        session = null;
        return view.list();
      }
      await view.refresh();
    },
    refresh: async () => {
      if (listing) return loadList();
      const s = session;
      if (!s || s.dirty()) return;
      const fresh = await act.load(s.note().id);
      // Switched to another note while it was being read.
      if (session !== s) return;
      if (!fresh) {
        s.close();
        session = null;
        return view.list();
      }
      if (s.take(fresh)) act.setTitle(fresh.title);
    },
    flush: async () => {
      await session?.save();
    },
    finishDelete: () => undo.finish(),
  };
  return view;
}
