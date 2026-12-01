import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdownKeymap } from "@codemirror/lang-markdown";
import { Annotation, Compartment, EditorState, Transaction, type Extension } from "@codemirror/state";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { boxOn, notePreviewExtensions, picturesFrom, tickBox, type Pictures } from "./note-preview";

/// Ledger's note editor: CodeMirror over the note's own Markdown, which it never rewrites. It
/// keeps undo, input methods, spell check and screen readers; Kairo adds the list and bold keys,
/// the length cap, and taking a newer text from elsewhere.

const MAX_CHARS = 100_000;

const BOX = /^(\s*[-*] )\[([ xX])\](.*)$/;

const ITEM = /^(\s*)([-*] \[[ xX]\] |[-*] |(\d+)\. )(.*)$/;

/// Enter on a list item: the next item's marker on a new line (a box unticked, a number one
/// more), or, on an empty item, the list's end. Null when the line isn't a list item.
export function continueList(text: string, caret: number): { text: string; caret: number } | null {
  const start = text.lastIndexOf("\n", caret - 1) + 1;
  const endAt = text.indexOf("\n", caret);
  const end = endAt === -1 ? text.length : endAt;
  const m = ITEM.exec(text.slice(start, end));
  if (!m) return null;
  const [, indent, marker, num, rest] = m;
  if (!rest.trim() && caret === end) {
    // An empty item ends the list: its marker goes, and so does the line it was on.
    const before = text.slice(0, start);
    const after = text.slice(end);
    return { text: before + after, caret: before.length };
  }
  const next = num !== undefined ? `${Number(num) + 1}. ` : marker.includes("[") ? `${marker[0]} [ ] ` : marker;
  const insert = `\n${indent}${next}`;
  return { text: text.slice(0, caret) + insert + text.slice(caret), caret: caret + insert.length };
}

/// A click at `caret` inside a checkbox's brackets ticks or unticks it; null elsewhere.
export function toggleBoxAt(text: string, caret: number): string | null {
  const start = text.lastIndexOf("\n", caret - 1) + 1;
  const endAt = text.indexOf("\n", start);
  const lineText = text.slice(start, endAt === -1 ? text.length : endAt);
  const m = BOX.exec(lineText);
  if (!m) return null;
  const open = start + m[1].length;
  if (caret < open || caret > open + 3) return null;
  const now = m[2] === " " ? "x" : " ";
  return text.slice(0, open + 1) + now + text.slice(open + 2);
}

/// `mark` around the selection, which stays on the text inside; with none, a pair of marks
/// with the caret between them.
export function wrapSelection(text: string, start: number, end: number, mark: string): { text: string; start: number; end: number } {
  const out = text.slice(0, start) + mark + text.slice(start, end) + mark + text.slice(end);
  return { text: out, start: start + mark.length, end: end + mark.length };
}

export type Editor = {
  el: HTMLElement;
  set(text: string): void;
  value(): string;
  focus(): void;
  /** Wraps the selection in `mark` (** for bold, * for italic), as Ctrl+B and Ctrl+I do. */
  wrap(mark: string): void;
  /** Starts the caret's line with an unticked box. */
  box(): void;
  /** What screen readers call it: "Note" until set. */
  label(name: string): void;
  /** Puts `text` at the cursor, in place of any selection, as typed. */
  insert(text: string): void;
  /** Puts `text` on a line of its own at the cursor, in place of any selection, the cursor after
   *  it. False, and nothing put in, when the note has no room for it. */
  insertLine(text: string): boolean;
  /** Gives the note's pictures another source: the pictures are drawn again, and nothing else. */
  pictures(from: Pictures): void;
  /** A font or text size changed around it: measure the lines again, so its scrolling and heights follow. */
  remeasure(): void;
  /** Takes the editor off the page and stops it listening; its text can still be read. */
  destroy(): void;
};

/// A text put in place from outside: not typing, so not reported, undone or cut.
const outside = Annotation.define<boolean>();

/// The one stretch where two texts differ: what lies between their shared start and end.
function differing(old: string, next: string): { from: number; to: number; insert: string } {
  let head = 0;
  while (head < old.length && head < next.length && old[head] === next[head]) head++;
  let tail = 0;
  while (tail < old.length - head && tail < next.length - head && old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  return { from: head, to: old.length - tail, insert: next.slice(head, next.length - tail) };
}

/// Typing or pasting past the cap loses the end of what was put in, never what was there.
const cap = EditorState.transactionFilter.of((tr) => {
  // A note can arrive longer than the cap (Kairo counts an emoji as one character, the editor
  // as two): it may be changed, but not grow.
  let over = tr.newDoc.length - Math.max(MAX_CHARS, tr.startState.doc.length);
  if (!tr.docChanged || over <= 0 || tr.annotation(outside)) return tr;
  const added: [number, number][] = [];
  tr.changes.iterChanges((_a, _b, from, to) => added.push([from, to]));
  const cuts: { from: number; to: number }[] = [];
  for (const [from, to] of added.reverse()) {
    if (over <= 0) break;
    let start = Math.max(from, to - over);
    // Not half of a character written as two (an emoji).
    if (start > from && /[\uDC00-\uDFFF]/.test(tr.newDoc.sliceString(start, start + 1))) start--;
    over -= to - start;
    cuts.unshift({ from: start, to });
  }
  return [tr, { changes: cuts, sequential: true }];
});

/// `prompt` shows faintly while the note is empty. `extensions` add to the editor.
export function mountEditor(root: HTMLElement, text: string, onChange: (text: string) => void, prompt = "", extensions: Extension[] = []): Editor {
  const el = document.createElement("div");
  el.className = "note-editor";
  root.replaceChildren(el);

  const value = (): string => view.state.doc.toString();

  // A list's next marker, or its end, counts as typing, so Ctrl+Z undoes it. Only the part that
  // differs is replaced.
  const replace = (next: string, anchor: number, head = anchor) =>
    view.dispatch({ changes: differing(value(), next), selection: { anchor, head }, userEvent: "input", scrollIntoView: true });

  /// Ticks or unticks a "- [ ]" box on the line at `pos`, if `column` is in its brackets; with
  /// no column, wherever on the line `pos` is.
  const tick = (pos: number, column?: number): boolean => {
    const line = view.state.doc.lineAt(pos);
    // A line that came with a Windows line end keeps its \r, which isn't part of the item.
    const bare = line.text.replace(/\r$/, "");
    const open = bare.indexOf("[");
    const next = toggleBoxAt(bare, column ?? open);
    if (next === null) return false;
    view.dispatch({ changes: { from: line.from + open + 1, to: line.from + open + 2, insert: next[open + 1] }, userEvent: "input" });
    return true;
  };

  /// Ctrl/Cmd+Enter: the box drawn on the cursor's line, or one typed too bare to be drawn.
  const tickLine = (): boolean => {
    const { head } = view.state.selection.main;
    const open = boxOn(view.state, head);
    if (open === null) return tick(head);
    tickBox(view, open);
    return true;
  };

  const enter = (): boolean => {
    const { empty, head } = view.state.selection.main;
    const next = empty ? continueList(value(), head) : null;
    if (next) replace(next.text, next.caret);
    // Not a list item: the keys below it have their turn.
    return next !== null;
  };

  // Two insertions, leaving the selected text where it is. With no room for both marks neither
  // goes in; the key is still taken, so nothing else answers it.
  const wrap = (mark: string): boolean => {
    const { from, to } = view.state.selection.main;
    if (view.state.doc.length + 2 * mark.length > MAX_CHARS) return true;
    view.dispatch({
      changes: [
        { from, insert: mark },
        { from: to, insert: mark },
      ],
      selection: { anchor: from + mark.length, head: to + mark.length },
      userEvent: "input",
      scrollIntoView: true,
    });
    return true;
  };

  const named = new Compartment();
  const shown = new Compartment();
  const name = (label: string) => EditorView.contentAttributes.of({ "aria-label": label });

  const view: EditorView = new EditorView({
    parent: el,
    state: EditorState.create({
      doc: text,
      extensions: [
        // Only \n ends a line, so a text that has \r\n keeps it, byte for byte.
        EditorState.lineSeparator.of("\n"),
        // What's pasted or dropped brings no \r with it.
        EditorView.clipboardInputFilter.of((t) => t.replace(/\r\n?/g, "\n")),
        cap,
        history(),
        // Markdown, drawn as it's typed.
        notePreviewExtensions(),
        shown.of([]),
        EditorView.lineWrapping,
        named.of(name("Note")),
        EditorView.contentAttributes.of({ spellcheck: "true", autocorrect: "on" }),
        prompt ? placeholder(prompt) : [],
        // No Tab binding: it leaves the editor, as it leaves any field.
        keymap.of([
          { key: "Enter", run: enter },
          { key: "Mod-b", run: () => wrap("**") },
          { key: "Mod-i", run: () => wrap("*") },
          { key: "Mod-Enter", run: tickLine },
          ...markdownKeymap,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.domEventHandlers({
          click: () => {
            const { empty, head } = view.state.selection.main;
            if (empty) tick(head, head - view.state.doc.lineAt(head).from);
          },
        }),
        EditorView.updateListener.of((u) => {
          if (u.transactions.some((tr) => tr.docChanged && !tr.annotation(outside))) onChange(value());
        }),
        ...extensions,
      ],
    }),
  });

  return {
    el,
    // A newer text from elsewhere (the other window, another computer) keeps the caret where it
    // was, as far as the new text reaches. Undo passes over it.
    set: (t) => {
      const { anchor, head } = view.state.selection.main;
      view.dispatch({
        changes: differing(value(), t),
        selection: { anchor: Math.min(anchor, t.length), head: Math.min(head, t.length) },
        annotations: [outside.of(true), Transaction.addToHistory.of(false)],
      });
    },
    value,
    focus: () => view.focus(),
    wrap: (m) => {
      wrap(m);
      view.focus();
    },
    box: () => {
      const caret = view.state.selection.main.head;
      const line = view.state.doc.lineAt(caret);
      if (!/^\s*[-*] \[[ xX]\] /.test(line.text)) {
        view.dispatch({ changes: { from: line.from, insert: "- [ ] " }, selection: { anchor: caret + 6 }, userEvent: "input", scrollIntoView: true });
      }
      view.focus();
    },
    label: (label) => view.dispatch({ effects: named.reconfigure(name(label)) }),
    insert: (t) => view.dispatch({ ...view.state.replaceSelection(t), userEvent: "input", scrollIntoView: true }),
    insertLine: (t) => {
      const { from, to } = view.state.selection.main;
      const { doc } = view.state;
      const before = from > doc.lineAt(from).from ? "\n" : "";
      // The rest of its line, if any, goes on a line below.
      const rest = doc.lineAt(to).to > to || to === doc.length;
      const put = before + t + (rest ? "\n" : "");
      // Past the cap the end would be cut off: half a picture's line.
      if (doc.length - (to - from) + put.length > MAX_CHARS) return false;
      // With no break added, the one already after the line is stepped over.
      const caret = from + put.length + (rest ? 0 : 1);
      view.dispatch({ changes: { from, to, insert: put }, selection: { anchor: caret }, userEvent: "input", scrollIntoView: true });
      return true;
    },
    pictures: (from) => view.dispatch({ effects: shown.reconfigure(picturesFrom(from)) }),
    remeasure: () => view.requestMeasure(),
    destroy: () => view.destroy(),
  };
}
