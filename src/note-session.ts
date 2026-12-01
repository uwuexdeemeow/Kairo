import type { Note, NoteStyle, Paper } from "./api";
import { mountEditor, type Editor } from "./note-editor";
import { glyph } from "./glyphs";
import { blobOf, cached, fit, nameOf, pictureEvents, pictureLine, PICTURE_TYPES } from "./note-pictures";
import { drawStyle, mountStyle, styleOf } from "./note-style";
import type { Pictures } from "./note-preview";
import { IS_MAC, h } from "./ui";

/// One open note being written in: Ledger's editor, saved a moment after typing stops, the
/// footer saying whether it's kept, and B / I / ☐. Ledger's Notes and the pop-out window both
/// write through this, so they save and recover the same way.

/// Shown faintly in an empty note: what it can hold.
export const PROMPT = "# A title\nAnything below it. - [ ] makes a checkbox, **bold**, *italic*.";
export const SAVE_AFTER_MS = 500;
/// A save that failed (the database busy, say) is tried again after this.
export const RETRY_AFTER_MS = 3000;
export const SYNC_AFTER_MS = 30_000;

/// The papers a note can be written on, as the Paper dropdown lists them.
export const PAPERS: [Paper, string][] = [
  ["lined", "Lined"],
  ["blank", "Blank"],
  ["dotted", "Dotted"],
  ["grid", "Grid"],
];

/// A picture's line, whole, wherever it stands: its name is no words of the note's.
const PICTURE = /!\[[^\]]*\]\(picture:[0-9a-f]{16}\)/g;

export function wordCount(body: string): number {
  return body.replace(PICTURE, " ").replace(/[#*_`>\[\]()-]/g, " ").split(/\s+/).filter((w) => /\w/.test(w)).length;
}

/// A toolbar button that acts on the note without taking the keyboard from it, so the
/// selection stays.
/// `keys`, when it has a shortcut, as aria-keyshortcuts names them ("Control+B").
/// The key shortcuts are pressed with, as shown and as aria-keyshortcuts names it.
const MOD = IS_MAC ? "⌘" : "Ctrl";
const MOD_KEY = IS_MAC ? "Meta" : "Control";

export function noteTool(name: string, label: string, content: string | Node, run: () => void, keys?: string): HTMLButtonElement {
  const b = h("button", { class: "note-tool", "data-tool": name, title: label, "aria-label": label, ...(keys ? { "aria-keyshortcuts": keys } : {}) }, content) as HTMLButtonElement;
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", run);
  return b;
}

/// What a note's pictures need of the page around it.
export type PictureActions = {
  /** Keeps a picture (base64); its id. */
  addPicture(data: string): Promise<string>;
  /** Where the note's pictures are shown from. */
  pictures: Pictures;
  /** The picture on the clipboard as base64 PNG, for where the web view gives none on paste. */
  clipboardPicture(): Promise<string | null>;
};

export type SessionActions = PictureActions & {
  /** null when the note was deleted elsewhere. */
  save(id: string, body: string): Promise<Note | null>;
  setPaper(id: string, paper: Paper): Promise<void>;
  setStyle(id: string, style: NoteStyle): Promise<void>;
  /** Typing stopped a while ago: time to let combined computers have it. */
  syncSoon(): void;
};

export type SessionHooks = {
  /** The note as kept, after each save. */
  kept(note: Note): void;
  /** It was deleted elsewhere meanwhile. */
  gone(): void;
  /** Typed in (after the footer says so). */
  typed?(): void;
  /** More of the footer, after whether it's kept and its words. */
  footExtra?(note: Note): Node[];
};

export type NoteSession = {
  editor: Editor;
  note(): Note;
  /** Typed since the last save: what's on screen is newer than what's kept. */
  dirty(): boolean;
  /** Saves what's typed, if anything: whether it's kept now. A failure leaves it unsaved and
   *  tried again; a note that isn't kept mustn't be put away. */
  save(): Promise<boolean>;
  /** A newer copy from elsewhere: taken (the caret kept) unless typing here is waiting to be
   *  kept. Whether it was. */
  take(fresh: Note): boolean;
  /** Pictures put in at the cursor, one line each, in the order given. Each is checked and drawn
   *  smaller if it's large; one that can't be added is said so in the footer, and the rest go on.
   *  Nothing is put in once the note is closed. */
  addPictures(files: Blob[]): Promise<void>;
  /** Puts this text in place of what's there, as typed here, and saves it now. */
  replace(body: string): Promise<boolean>;
  /** The note is put away (another opened, or deleted): nothing more is saved. */
  close(): void;
  /** Says why the note is staying open: its save is failing. Copy text is offered at once. */
  blocked(): void;
  foot: HTMLElement;
  /** B, I and ☐, as a group. */
  tools(): HTMLElement;
  /** The Paper dropdown: the same one each time, so it can be put back in a redrawn bar. */
  paper: HTMLElement;
  /** The Style button and its panel (font, text size, paper colour), by the Paper dropdown. */
  style: HTMLElement;
};

export function openNoteSession(box: HTMLElement, first: Note, act: SessionActions, hooks: SessionHooks): NoteSession {
  let note: Note = { ...first, ...styleOf(first) };
  let dirty = false;
  // Saves that have failed in a row: the footer says it'll be tried again, and after a couple
  // offers the text to copy somewhere safe.
  let failures = 0;
  let closed = false;
  let saveTimer = 0;
  let syncTimer = 0;
  // Screen readers hear only a save failing, a note held open because of it, and recovering:
  // not "Saving… Saved" at every pause in the typing.
  const state = h("span", { class: "note-state" });
  const told = h("span", { class: "sr-only", "aria-live": "polite" });
  // A message held over the state for a moment: why the note can't be put away yet.
  let held = "";
  const rest = h("span", { class: "note-foot-rest" });
  const copy = h("button", { class: "link-btn note-copy" }, "Copy text") as HTMLButtonElement;
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(editor.value());
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Couldn't copy";
    }
  });
  // Why a picture wasn't added, until the next one is tried or typing goes on.
  const pictureSays = h("span", { class: "note-picture-says", role: "status" });
  const foot = h("div", { class: "note-foot" }, state, rest, pictureSays, told);

  const drawFoot = () => {
    const words = wordCount(editor.value());
    // Quiet while typing goes well: a line that flips to "Saving…" on every key is noise, and only
    // a failure (or its absence, as "Saved") is worth saying.
    const said = held || (failures ? "Not saved yet. Trying again…" : dirty ? "" : "Saved");
    if (state.textContent !== said) state.textContent = said;
    state.classList.toggle("unsaved", failures > 0);
    rest.replaceChildren(h("span", {}, `${words} word${words === 1 ? "" : "s"}`), ...(hooks.footExtra?.(note) ?? []));
    if (failures >= 2 || held) {
      if (!copy.isConnected) foot.append(copy);
    } else {
      copy.remove();
      copy.textContent = "Copy text";
    }
  };

  const save = async (): Promise<boolean> => {
    window.clearTimeout(saveTimer);
    if (closed) return true;
    if (!dirty) return failures === 0;
    const body = editor.value();
    // Typing while it saves marks it dirty again, for the next save.
    dirty = false;
    let kept: Note | null;
    try {
      kept = await act.save(note.id, body);
    } catch {
      if (closed) return false;
      // Still unsaved: kept on screen, not taken over by an older copy, and tried again.
      dirty = true;
      failures++;
      if (failures === 1) told.textContent = "Not saved yet. Trying again.";
      drawFoot();
      saveTimer = window.setTimeout(() => void save(), RETRY_AFTER_MS);
      return false;
    }
    if (closed) return true;
    if (failures) told.textContent = "Saved.";
    failures = 0;
    held = "";
    if (!kept) {
      hooks.gone();
      return true;
    }
    // The paper and style are what's chosen here: a save that set out before a new choice brings
    // the old one.
    note = { ...kept, paper: note.paper, ...styleOf(note) };
    hooks.kept(kept);
    drawFoot();
    // Typed while it saved: that's saved too before it counts as kept.
    return dirty ? save() : true;
  };

  const editor = mountEditor(
    box,
    first.body,
    () => {
      dirty = true;
      pictureSays.textContent = "";
      drawFoot();
      hooks.typed?.();
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => void save(), SAVE_AFTER_MS);
      window.clearTimeout(syncTimer);
      syncTimer = window.setTimeout(() => act.syncSoon(), SYNC_AFTER_MS);
    },
    PROMPT,
    [
      pictureEvents({
        files: (files) => void addPictures(files),
        clipboard: () =>
          void act.clipboardPicture().then(
            (data) => (data && !closed ? addPictures([blobOf(data)]) : undefined),
            () => {},
          ),
      }),
    ],
  );

  // The pictures as asked for so far. One that wasn't there, or was only here, may be there by the
  // next refresh: then a fresh cache is given, and only the pictures are drawn again.
  let seen = cached(act.pictures);
  editor.pictures(seen);
  const refreshPictures = () => {
    if (closed || !seen.stale()) return;
    seen = cached(act.pictures);
    editor.pictures(seen);
  };

  // One at a time, so pictures land in the order they came, however long each takes to draw.
  let adding: Promise<void> = Promise.resolve();
  /// Why it wasn't added, or null once it is.
  const addOne = async (file: Blob): Promise<string | null> => {
    const fitted = await fit(file);
    // The note was put away meanwhile, or another opened in its place: this picture is no longer
    // for it.
    if (closed) return null;
    if (!fitted.ok) return fitted.why;
    let id: string;
    try {
      id = await act.addPicture(fitted.data);
    } catch {
      return "That picture couldn't be added.";
    }
    if (closed) return null;
    return editor.insertLine(pictureLine(nameOf(file), id)) ? null : "There's no room for that picture in this note.";
  };
  const addPictures = (files: Blob[]): Promise<void> => {
    if (closed) return Promise.resolve();
    pictureSays.textContent = "";
    // One that fails unexpectedly says so and goes on: the chain must not end, or no picture could
    // be added again while the note is open.
    adding = adding.then(async () => {
      const said = new Set<string>();
      for (const file of files) {
        let why: string | null;
        try {
          why = await addOne(file);
        } catch {
          why = "That picture couldn't be added.";
        }
        if (why) said.add(why);
      }
      // After the lines are in: putting them in is typing, which clears what was said.
      if (!closed) pictureSays.textContent = [...said].join(" ");
    });
    return adding;
  };

  // The Picture button's file chooser: one, kept through redrawn bars.
  const chooser = h("input", { type: "file", accept: PICTURE_TYPES.join(","), multiple: "", class: "sr-only", tabindex: "-1", "aria-hidden": "true" }) as HTMLInputElement;
  chooser.addEventListener("change", () => {
    const files = [...(chooser.files ?? [])];
    // The same file may be chosen again.
    chooser.value = "";
    if (files.length) void addPictures(files);
    editor.focus();
  });
  // Named by the note it holds, so a screen reader says which one it's in.
  editor.label(first.title ? `Note: ${first.title}` : "Note");
  drawFoot();

  // The paper is drawn by the stylesheet, on the box around the editor.
  const paperPick = h("select", { class: "note-paper-pick", "aria-label": "Paper", title: "Paper" }) as HTMLSelectElement;
  paperPick.replaceChildren(...PAPERS.map(([value, label]) => h("option", { value }, label)));
  const showPaper = () => {
    box.dataset.paper = note.paper;
    paperPick.value = note.paper;
  };
  showPaper();
  paperPick.addEventListener("change", async () => {
    const paper = paperPick.value as Paper;
    const before = note.paper;
    if (closed || paper === before) return;
    note = { ...note, paper };
    showPaper();
    hooks.kept(note);
    try {
      await act.setPaper(note.id, paper);
    } catch {
      // Not kept: back to the paper that is, rather than show one that will be lost.
      if (closed || note.paper !== paper) return;
      note = { ...note, paper: before };
      showPaper();
      hooks.kept(note);
    }
  });

  // The same for the font, text size and paper colour: on the box, drawn by the stylesheet.
  const style = mountStyle(
    () => styleOf(note),
    async (chosen) => {
      const before = styleOf(note);
      if (closed || (chosen.font === before.font && chosen.size === before.size && chosen.tint === before.tint)) return;
      note = { ...note, ...chosen };
      showStyle();
      hooks.kept(note);
      try {
        await act.setStyle(note.id, chosen);
      } catch {
        // Not kept: back to the style that is, unless another choice has come since.
        const now = styleOf(note);
        if (closed || now.font !== chosen.font || now.size !== chosen.size || now.tint !== chosen.tint) return;
        note = { ...note, ...before };
        showStyle();
        hooks.kept(note);
      }
    },
  );
  function showStyle() {
    const was = box.dataset.font ? `${box.dataset.font}/${box.dataset.size}` : "";
    drawStyle(box, styleOf(note));
    // The font and size change what a line measures; the colour doesn't.
    if (was && was !== `${box.dataset.font}/${box.dataset.size}`) editor.remeasure();
    style.refresh();
  }
  showStyle();

  return {
    editor,
    note: () => note,
    dirty: () => dirty,
    save,
    addPictures,
    take: (fresh) => {
      // A picture may have come in whatever is typed here.
      refreshPictures();
      if (dirty || closed) return false;
      if (fresh.body !== editor.value()) editor.set(fresh.body);
      note = { ...fresh, ...styleOf(fresh) };
      showPaper();
      showStyle();
      drawFoot();
      return true;
    },
    replace: (body) => {
      editor.set(body);
      dirty = true;
      return save();
    },
    close: () => {
      closed = true;
      window.clearTimeout(saveTimer);
      editor.destroy();
    },
    blocked: () => {
      held = "Not saved yet: copy the text, or wait while Kairo tries again.";
      told.textContent = held;
      drawFoot();
    },
    foot,
    tools: () =>
      h(
        "span",
        { class: "note-tools" },
        noteTool("bold", `Bold (${MOD}+B)`, "B", () => editor.wrap("**"), `${MOD_KEY}+B`),
        noteTool("italic", `Italic (${MOD}+I)`, "I", () => editor.wrap("*"), `${MOD_KEY}+I`),
        noteTool("box", "Checkbox", glyph("box"), () => editor.box()),
        noteTool("picture", "Add a picture", glyph("picture"), () => chooser.click()),
        chooser,
      ),
    paper: h("span", { class: "note-paper" }, paperPick),
    style: style.el,
  };
}
