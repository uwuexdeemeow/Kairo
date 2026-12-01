import { markdownLanguage } from "@codemirror/lang-markdown";
import { Language, syntaxTree } from "@codemirror/language";
import { Facet, Prec, StateEffect, StateField, type EditorState, type Extension, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, keymap, WidgetType, type DecorationSet } from "@codemirror/view";
import type { MarkdownConfig, MarkdownParser } from "@lezer/markdown";

/// What Ledger's note editor draws over a note's Markdown: formatting in place of marks, boxes,
/// bullets, dividers, tables and pictures. The text itself is never changed (but for a box being
/// ticked), nothing in it is read as HTML, and nothing in it is fetched from the web.

/// Where a note's own pictures come from, by the id in `![name](picture:id)`.
export type Pictures = { load(id: string): Promise<{ url: string; localOnly: boolean } | null> };

type Node = ReturnType<typeof syntaxTree>["topNode"];

// ==highlight==, which Markdown's parser doesn't know.
const MARKER = { resolve: "Highlight", mark: "HighlightMark" };
const EQUALS = 61;
const highlight: MarkdownConfig = {
  defineNodes: ["Highlight", "HighlightMark"],
  parseInline: [
    {
      name: "Highlight",
      parse(cx, next, pos) {
        // Two of them exactly: a === b is text.
        if (next !== EQUALS || cx.char(pos + 1) !== EQUALS || cx.char(pos + 2) === EQUALS || cx.char(pos - 1) === EQUALS) return -1;
        const nextIsNotSpace = /\S/.test(cx.slice(pos + 2, pos + 3));
        const previousIsNotSpace = /\S/.test(cx.slice(pos - 1, pos));
        return cx.addDelimiter(MARKER, pos, pos + 2, nextIsNotSpace, previousIsNotSpace);
      },
      after: "Emphasis",
    },
  ],
};

// The same language data as markdownLanguage, so Markdown's keys still know their text.
const language = new Language(markdownLanguage.data, (markdownLanguage.parser as MarkdownParser).configure(highlight), [], "markdown");

const SPANS: Record<string, string> = {
  StrongEmphasis: "md-b",
  Emphasis: "md-i",
  Strikethrough: "md-s",
  Highlight: "md-hl",
  InlineCode: "md-c",
  Link: "md-link",
  Autolink: "md-link",
};

const MARKS = new Set(["HeaderMark", "EmphasisMark", "CodeMark", "StrikethroughMark", "HighlightMark", "QuoteMark"]);

/// Where a link's words are, if it is one with words and an address: [words](address). Other
/// brackets ([draft], [a][b]) stay as typed.
function linkText(node: Node): { from: number; to: number } | null {
  const [open, close] = node.getChildren("LinkMark");
  if (!open || !close || close.from <= open.to) return null;
  // An address among the words is one of them, not the link's.
  if (!node.getChildren("URL").some((url) => url.from >= close.to)) return null;
  return { from: open.to, to: close.from };
}

/// Whether `node` is a mark, unseen off the cursor's line.
function isMark(node: Node): boolean {
  if (MARKS.has(node.name)) return true;
  if (node.name !== "LinkMark" && node.name !== "URL") return false;
  const parent = node.parent!;
  if (parent.name === "Link") {
    const words = linkText(parent);
    return words !== null && (node.name === "LinkMark" || node.from >= words.to);
  }
  return node.name === "LinkMark" && parent.name === "Autolink";
}

/// `from`–`to` of `node` as it reads, appended to `parent`: elements and text only, never HTML.
function render(node: Node, doc: Text, from: number, to: number, parent: HTMLElement): void {
  let at = from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from < at || child.to > to) continue;
    parent.append(doc.sliceString(at, child.from));
    at = child.to;
    if (isMark(child)) continue;
    const link = child.name === "Link" ? linkText(child) : null;
    if (child.name === "Escape") parent.append(doc.sliceString(child.from + 1, child.to));
    else if (child.name === "Image" || (child.name === "Link" && !link)) parent.append(doc.sliceString(child.from, child.to));
    else if (SPANS[child.name]) {
      const span = parent.appendChild(document.createElement("span"));
      span.className = SPANS[child.name];
      render(child, doc, link?.from ?? child.from, link?.to ?? child.to, span);
    } else render(child, doc, child.from, child.to, parent);
  }
  parent.append(doc.sliceString(at, to));
}

/// A table row's cells by column; an empty one has no node of its own.
function cells(row: Node): (Node | null)[] {
  const out: (Node | null)[] = [null];
  for (let child = row.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableDelimiter") out.push(null);
    else if (child.name === "TableCell") out[out.length - 1] = child;
  }
  // Nothing outside the outer pipes is a column.
  if (out.length > 1 && !out[0]) out.shift();
  if (out.length > 1 && !out[out.length - 1]) out.pop();
  return out;
}

/// A press on a drawn block or picture puts the cursor at its start, which shows its Markdown.
function entered(el: HTMLElement, view: EditorView): void {
  el.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    view.dispatch({ selection: { anchor: view.posAtDOM(el) }, scrollIntoView: true, userEvent: "select" });
    view.focus();
  });
}

class Box extends WidgetType {
  constructor(
    readonly done: boolean,
    readonly line: string,
    readonly task: Node,
    readonly doc: Text,
  ) {
    super();
  }
  eq(other: Box) {
    return other.done === this.done && other.line === this.line;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "md-box";
    box.checked = this.done;
    // Tab leaves the editor; from the keyboard a box is ticked with Ctrl/Cmd+Enter on its line.
    box.tabIndex = -1;
    const marker = this.task.firstChild!;
    const name = document.createElement("span");
    render(this.task, this.doc, marker.to, Math.min(this.task.to, this.doc.lineAt(marker.from).to), name);
    box.setAttribute("aria-label", name.textContent!.trim() || "Task");
    // The cursor stays where it is.
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", (e) => {
      // The text says whether it's ticked, and the box is drawn again from it.
      e.preventDefault();
      const at = view.posAtDOM(box);
      const line = view.state.doc.lineAt(at);
      const open = line.from + line.text.indexOf("[", at - line.from);
      const now = view.state.sliceDoc(open + 1, open + 2) === " " ? "x" : " ";
      view.dispatch({ changes: { from: open + 1, to: open + 2, insert: now }, userEvent: "input" });
    });
    return box;
  }
}

/// A bullet or a divider. A click on it is a click in the text.
class Sign extends WidgetType {
  constructor(
    readonly name: string,
    readonly text: string,
    readonly role?: string,
  ) {
    super();
  }
  eq(other: Sign) {
    return other.name === this.name;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = this.name;
    el.textContent = this.text;
    if (this.role) el.setAttribute("role", this.role);
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

const BULLET = Decoration.replace({ widget: new Sign("md-bullet", "•") });
const RULE = Decoration.replace({ widget: new Sign("md-rule", "", "separator") });

class Table extends WidgetType {
  constructor(
    readonly source: string,
    readonly node: Node,
    readonly doc: Text,
  ) {
    super();
  }
  eq(other: Table) {
    return other.source === this.source;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "md-table";
    const table = wrap.appendChild(document.createElement("table"));
    const head = table.createTHead();
    const body = table.appendChild(document.createElement("tbody"));
    let columns = 0;
    for (let row = this.node.firstChild; row; row = row.nextSibling) {
      const header = row.name === "TableHeader";
      if (!header && row.name !== "TableRow") continue;
      const found = cells(row);
      if (header) columns = found.length;
      const tr = (header ? head : body).appendChild(document.createElement("tr"));
      for (let i = 0; i < columns; i++) {
        const cell = tr.appendChild(document.createElement(header ? "th" : "td"));
        const node = found[i];
        if (node) render(node, this.doc, node.from, node.to, cell);
      }
    }
    entered(wrap, view);
    return wrap;
  }
}

class Picture extends WidgetType {
  constructor(
    readonly id: string,
    readonly name: string,
    readonly pictures: Pictures,
  ) {
    super();
  }
  eq(other: Picture) {
    return other.id === this.id && other.name === this.name && other.pictures === this.pictures;
  }
  toDOM(view: EditorView) {
    const el = document.createElement("span");
    el.className = "md-picture";
    const missing = () => {
      el.textContent = `Picture not here: ${this.name}`;
      view.requestMeasure();
    };
    this.pictures.load(this.id).then((found) => {
      if (!found) return missing();
      const img = document.createElement("img");
      img.alt = this.name;
      img.addEventListener("load", () => view.requestMeasure());
      img.src = found.url;
      el.replaceChildren(img);
    }, missing);
    entered(el, view);
    return el;
  }
}

const picturesFacet = Facet.define<Pictures, Pictures | null>({ combine: (all) => all[0] ?? null });

/// A picture the note keeps. Any other address is left as text.
const KEPT = /^picture:([0-9a-f]{16})$/;

function draw(state: EditorState, focused: boolean): DecorationSet {
  const { doc } = state;
  const pictures = state.facet(picturesFacet);
  const out: Range<Decoration>[] = [];
  // The lines holding the cursor or a selection, which show their marks.
  const open = focused ? state.selection.ranges.map((r) => ({ from: doc.lineAt(r.from).from, to: doc.lineAt(r.to).to })) : [];
  const shown = (from: number, to = from) => open.some((r) => from <= r.to && to >= r.from);
  const span = (name: string, from: number, to: number) => {
    if (to > from) out.push(Decoration.mark({ class: name }).range(from, to));
  };
  const lines = (name: string, from: number, to: number) => {
    const deco = Decoration.line({ class: name });
    for (let line = doc.lineAt(from); ; line = doc.line(line.number + 1)) {
      out.push(deco.range(line.from));
      if (line.to >= to) break;
    }
  };
  /// Past the spaces and tabs at `pos`, `most` of them at most.
  const past = (pos: number, most = Infinity) => {
    const end = Math.min(doc.lineAt(pos).to, pos + most);
    while (pos < end && /[ \t]/.test(doc.sliceString(pos, pos + 1))) pos++;
    return pos;
  };

  syntaxTree(state).iterate({
    enter: (ref) => {
      const { name, from, to } = ref;
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
      if (heading) lines(`md-h md-h${heading[1]}`, from, to);
      else if (name === "Blockquote") lines("md-quote", from, to);
      else if (name === "FencedCode" || name === "CodeBlock") lines("md-codeline", from, to);
      else if (name === "HorizontalRule") {
        if (!shown(from)) out.push(RULE.range(from, to));
      } else if (name === "Table") {
        const node = ref.node;
        // One inside a list or a quote stays as text: drawn, it would cover their marks.
        if (node.parent!.name !== "Document") return;
        const first = doc.lineAt(from).from;
        const last = doc.lineAt(to).to;
        if (!shown(first, last)) {
          const widget = new Table(doc.sliceString(from, to), node, doc);
          out.push(Decoration.replace({ widget, block: true }).range(first, last));
        }
        // With the cursor in it, all of it is its Markdown.
        return false;
      } else if (name === "Image") {
        const node = ref.node;
        const url = node.getChild("URL");
        const kept = url && KEPT.exec(doc.sliceString(url.from, url.to));
        if (kept && pictures && !shown(from, to) && doc.lineAt(from).to >= to) {
          const [start, end] = node.getChildren("LinkMark");
          const widget = new Picture(kept[1], doc.sliceString(start.to, end.from), pictures);
          out.push(Decoration.replace({ widget }).range(from, to));
        }
        // Any other picture stays as typed, all of it.
        return false;
      } else if (name === "ListMark") {
        const item = ref.node.parent!;
        // A task's box takes its dash's place.
        if (!shown(from) && item.parent!.name === "BulletList" && !item.getChild("Task")) out.push(BULLET.range(from, to));
      } else if (name === "Task") {
        const task = ref.node;
        const marker = task.firstChild!;
        const done = /x/i.test(doc.sliceString(marker.from, marker.to));
        if (done) span("md-done-text", past(marker.to), to);
        if (!shown(marker.from)) {
          const item = task.parent!;
          const start = item.parent!.name === "BulletList" ? item.firstChild!.from : marker.from;
          const widget = new Box(done, doc.sliceString(marker.to, doc.lineAt(marker.from).to), task, doc);
          // With the space after it, so a click beside the box isn't a click in its brackets.
          out.push(Decoration.replace({ widget }).range(start, past(marker.to, 1)));
        }
      } else if (name in SPANS) {
        if (name !== "Link" || linkText(ref.node)) span(SPANS[name], from, to);
      } else if (MARKS.has(name) || name === "LinkMark" || name === "URL") {
        if (to > from && !shown(from) && isMark(ref.node)) {
          // A heading's and a quote's mark take the space after them.
          const end = name === "HeaderMark" ? past(to) : name === "QuoteMark" ? past(to, 1) : to;
          out.push(Decoration.replace({}).range(from, end));
        }
      }
    },
  });
  return Decoration.set(out, true);
}

const focusChanged = StateEffect.define<boolean>();

// A field, not a view plugin: a table replaces whole lines, which only a field may.
const preview = StateField.define<{ focused: boolean; drawn: DecorationSet }>({
  create: (state) => ({ focused: false, drawn: draw(state, false) }),
  update(value, tr) {
    let { focused } = value;
    for (const effect of tr.effects) if (effect.is(focusChanged)) focused = effect.value;
    const same =
      focused === value.focused &&
      !tr.docChanged &&
      !tr.selection &&
      // The parser got further.
      syntaxTree(tr.state) === syntaxTree(tr.startState) &&
      tr.state.facet(picturesFacet) === tr.startState.facet(picturesFacet);
    return same ? value : { focused, drawn: draw(tr.state, focused) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.drawn),
});

/// Arrow Up and Down would pass over a drawn table; from the row beside one, they go into it.
function into(view: EditorView, down: boolean): boolean {
  const range = view.state.selection.main;
  if (!range.empty) return false;
  const { doc } = view.state;
  const line = doc.lineAt(range.head);
  const number = line.number + (down ? 1 : -1);
  if (number < 1 || number > doc.lines) return false;
  const next = doc.line(number);
  let block = false;
  view.state.field(preview).drawn.between(next.from, next.to, (from, to, deco) => {
    if (deco.spec.block && (down ? from === next.from : to === next.to)) block = true;
  });
  // A wrapped line's other rows come first.
  if (!block || doc.lineAt(view.moveVertically(range, down).head).number === line.number) return false;
  view.dispatch({ selection: { anchor: next.from + Math.min(range.head - line.from, next.length) }, scrollIntoView: true, userEvent: "select" });
  return true;
}

const base: Extension = [
  language,
  preview,
  EditorView.focusChangeEffect.of((_state, focusing) => focusChanged.of(focusing)),
  // Ahead of the usual arrow keys.
  Prec.high(
    keymap.of([
      { key: "ArrowDown", run: (view) => into(view, true) },
      { key: "ArrowUp", run: (view) => into(view, false) },
    ]),
  ),
];

/// Markdown drawn as it's typed. With `pictures`, the note's own pictures are drawn too: an
/// editor that already has this may be given it again, with them.
export function notePreviewExtensions(pictures?: Pictures): Extension {
  return pictures ? [base, picturesFacet.of(pictures)] : base;
}
