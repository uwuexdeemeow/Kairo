import { markdownLanguage } from "@codemirror/lang-markdown";
import { undo } from "@codemirror/commands";
import { EditorSelection } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountEditor, type Editor } from "./note-editor";
import { notePreviewExtensions, type Pictures } from "./note-preview";
import { keyIn, selectIn, viewIn } from "./note-test-helpers";

let root: HTMLElement;
let editor: Editor | undefined;

beforeEach(() => {
  document.body.innerHTML = `<div id="root"></div>`;
  root = document.getElementById("root")!;
});
afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

/// The editor hears of focus a moment after it moves.
const settle = () => new Promise((r) => setTimeout(r, 30));

/// `text` and an empty line after it, focused, with the cursor on that line.
async function show(text: string, pictures?: Pictures): Promise<Editor> {
  editor?.destroy();
  editor = mountEditor(root, `${text}\n`, () => {}, "", pictures ? [notePreviewExtensions(pictures)] : []);
  editor.focus();
  selectIn(root, text.length + 1);
  await settle();
  return editor;
}

const lines = () => [...root.querySelectorAll<HTMLElement>(".cm-line")];
const texts = () => lines().map((l) => l.textContent);
const all = (selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
const head = () => viewIn(root)!.state.selection.main.head;

describe("marks", () => {
  it("shows a heading's mark only on the cursor's line, while focused", async () => {
    await show("# Trip");
    expect(lines()[0].classList.contains("md-h")).toBe(true);
    expect(lines()[0].classList.contains("md-h1")).toBe(true);
    expect(texts()[0]).toBe("Trip");
    selectIn(root, 3);
    expect(texts()[0]).toBe("# Trip");
    viewIn(root)!.contentDOM.blur();
    await settle();
    expect(texts()[0]).toBe("Trip");
    selectIn(root, 1);
    expect(texts()[0]).toBe("Trip");
  });

  it("draws every heading level, and a setext one", async () => {
    await show("## b\n### c\n#### d\n##### e\n###### f\n\nunder\n===");
    expect(lines().slice(0, 5).map((l) => /md-h(\d)/.exec(l.className)?.[1])).toEqual(["2", "3", "4", "5", "6"]);
    expect(texts().slice(6, 8)).toEqual(["under", ""]);
    expect(lines()[6].classList.contains("md-h1")).toBe(true);
  });

  it("draws inline formatting without its marks, and no link to follow", async () => {
    await show("**a** *b* ~~c~~ ==d== `e` [f](https://x.test)");
    const one = (c: string) => all(`.${c}`).map((e) => e.textContent);
    expect(one("md-b")).toEqual(["a"]);
    expect(one("md-i")).toEqual(["b"]);
    expect(one("md-s")).toEqual(["c"]);
    expect(one("md-hl")).toEqual(["d"]);
    expect(one("md-c")).toEqual(["e"]);
    expect(one("md-link")).toEqual(["f"]);
    expect(texts()[0]).toBe("a b c d e f");
    expect(root.querySelector("a[href]")).toBeNull();
  });

  it("shows the marks of every line a selection touches", async () => {
    await show("**a**\n**b**\n**c**");
    selectIn(root, 2, 8);
    expect(texts().slice(0, 3)).toEqual(["**a**", "**b**", "c"]);
  });

  it("leaves brackets that link nowhere as typed", async () => {
    await show("[draft] [a][b] [c]() [](https://x.test)\n\n[d]: https://x.test");
    expect(texts()[0]).toBe("[draft] [a][b] [c]() [](https://x.test)");
    expect(texts()[2]).toBe("[d]: https://x.test");
    expect(all(".md-link")).toEqual([]);
  });

  it("keeps a web address that is a link's words", async () => {
    await show("[https://a.test](https://b.test) [see www.a.test now](u) [https://c.test]\n\n|[https://a.test](u)|\n|-|");
    expect(texts()[0]).toBe("https://a.test see www.a.test now [https://c.test]");
    expect(root.querySelector("th")!.textContent).toBe("https://a.test");
  });

  it("takes three equals signs as text", async () => {
    await show("a === b === c");
    expect(all(".md-hl")).toEqual([]);
    expect(texts()[0]).toBe("a === b === c");
  });

  it("draws quotes and dividers", async () => {
    await show("> said\n> twice\n\n---");
    expect(texts().slice(0, 2)).toEqual(["said", "twice"]);
    expect(lines()[0].classList.contains("md-quote")).toBe(true);
    expect(lines()[1].classList.contains("md-quote")).toBe(true);
    expect(root.querySelector(".md-rule")).not.toBeNull();
    expect(texts()[3]).toBe("");
    selectIn(root, viewIn(root)!.state.doc.line(4).from);
    expect(root.querySelector(".md-rule")).toBeNull();
    expect(texts()[3]).toBe("---");
  });

  it("marks code blocks' lines and formats nothing inside", async () => {
    await show("```\n**a** ==b==\n# c\n- [ ] d\n```\n\n    **e**");
    expect(lines().slice(0, 5).every((l) => l.classList.contains("md-codeline"))).toBe(true);
    expect(lines()[6].classList.contains("md-codeline")).toBe(true);
    expect(texts().slice(1, 4)).toEqual(["**a** ==b==", "# c", "- [ ] d"]);
    expect(all(".md-b, .md-hl, .md-h, .md-box, .md-bullet")).toEqual([]);
  });

  it("keeps Markdown's own keys working", async () => {
    await show("- a");
    expect(markdownLanguage.isActiveAt(viewIn(root)!.state, 3)).toBe(true);
  });
});

describe("lists", () => {
  const list = "- [ ] milk\n- [x] eggs\n- bread";

  it("shows a box in place of a task's dash, and a bullet for the rest", async () => {
    await show(list);
    const boxes = all("input.md-box") as HTMLInputElement[];
    expect(boxes.map((b) => [b.type, b.checked, b.getAttribute("aria-label")])).toEqual([
      ["checkbox", false, "milk"],
      ["checkbox", true, "eggs"],
    ]);
    expect(texts().slice(0, 2)).toEqual(["milk", "eggs"]);
    expect(all(".md-bullet")).toHaveLength(1);
    expect(lines()[2].querySelector(".md-bullet")).not.toBeNull();
    expect(texts()[2]).not.toContain("-");
    expect(all(".md-done-text").map((e) => e.textContent)).toEqual(["eggs"]);
  });

  it("shows the Markdown on the cursor's line", async () => {
    await show(list);
    selectIn(root, 8);
    expect(texts()[0]).toBe("- [ ] milk");
    expect(all(".md-box")).toHaveLength(1);
  });

  it("ticks a box by click, which undo takes back", async () => {
    const ed = await show(list);
    const at = head();
    (all(".md-box")[0] as HTMLInputElement).click();
    expect(ed.value()).toBe("- [x] milk\n- [x] eggs\n- bread\n");
    expect((all(".md-box")[0] as HTMLInputElement).checked).toBe(true);
    expect(head()).toBe(at);
    undo(viewIn(root)!);
    expect(ed.value()).toBe(`${list}\n`);
  });

  it("ticks boxes in numbered, nested and quoted lists, and unticks", async () => {
    const ed = await show("1. [ ] one\n\n+ a\n  + [X] two\n\n> * [ ] three");
    const click = (n: number) => (all(".md-box")[n] as HTMLInputElement).click();
    expect(texts()[0]).toBe("1. one");
    click(0);
    click(1);
    click(2);
    expect(ed.value()).toBe("1. [x] one\n\n+ a\n  + [ ] two\n\n> * [x] three\n");
  });

  it("draws a box on the line after its dash, and ticking it leaves the dash", async () => {
    const ed = await show("-\n  [ ] x");
    expect(texts()[0]).toBe("-");
    expect(texts()[1]!.trim()).toBe("x");
    (all(".md-box")[0] as HTMLInputElement).click();
    expect(ed.value()).toBe("-\n  [x] x\n");
    // With the cursor on the dash's line, the box below stays one.
    selectIn(root, 1);
    expect(texts()[0]).toBe("-");
    (all(".md-box")[0] as HTMLInputElement).click();
    expect(ed.value()).toBe("-\n  [ ] x\n");
  });

  it("names a box by its line as it reads, and stays out of the Tab order", async () => {
    await show("- [ ] **buy** [milk](https://x.test)\n- [ ] ");
    const boxes = all(".md-box") as HTMLInputElement[];
    expect(boxes.map((b) => b.getAttribute("aria-label"))).toEqual(["buy milk", "Task"]);
    expect(boxes.map((b) => b.tabIndex)).toEqual([-1, -1]);
  });
});

describe("a press of the mouse", () => {
  const note = "**a**\n**b**";
  const press = (button = 0) =>
    viewIn(root)!.contentDOM.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button, buttons: 1, detail: 1 }));
  const point = (anchor: number, head = anchor) => viewIn(root)!.dispatch({ selection: { anchor, head }, userEvent: "select.pointer" });
  const release = () => document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));

  it("draws no new marks until it is released", async () => {
    await show(note);
    press();
    point(2);
    expect(texts().slice(0, 2)).toEqual(["a", "b"]);
    point(2, 8);
    expect(texts().slice(0, 2)).toEqual(["a", "b"]);
    release();
    expect(texts().slice(0, 2)).toEqual(["**a**", "**b**"]);
    point(2);
    expect(texts().slice(0, 2)).toEqual(["**a**", "b"]);
  });

  it("keeps the marks that were showing", async () => {
    await show(note);
    point(2);
    press();
    point(8);
    expect(texts().slice(0, 2)).toEqual(["**a**", "b"]);
    release();
    expect(texts().slice(0, 2)).toEqual(["a", "**b**"]);
  });

  it("waits for its release when it brings the focus", async () => {
    await show(note);
    viewIn(root)!.contentDOM.blur();
    await settle();
    // The press itself moves the focus to the editor.
    press();
    await settle();
    expect(document.activeElement).toBe(viewIn(root)!.contentDOM);
    point(2);
    expect(texts().slice(0, 2)).toEqual(["a", "b"]);
    release();
    expect(texts().slice(0, 2)).toEqual(["**a**", "b"]);
  });

  it.each([
    ["the window losing focus", () => window.dispatchEvent(new Event("blur"))],
    ["the mouse moving with no button down", () => document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, buttons: 0 }))],
    ["a drag of text ending", () => document.body.dispatchEvent(new Event("dragend", { bubbles: true }))],
  ])("is over, its release lost, at %s", async (_, lost) => {
    await show(note);
    press();
    point(2);
    document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, buttons: 1 }));
    expect(texts()[0]).toBe("a");
    lost();
    expect(texts()[0]).toBe("**a**");
  });

  it("holds nothing for another button", async () => {
    await show(note);
    press(2);
    point(2);
    expect(texts()[0]).toBe("**a**");
  });

  it("stops listening when the editor goes", async () => {
    const ed = await show(note);
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    press();
    const listening = added.mock.calls.map(([type, listener]) => [type, listener] as const);
    expect(listening.map(([type]) => type).sort()).toEqual(["blur", "dragend", "mousemove", "mouseup"]);
    ed.destroy();
    for (const [type, listener] of listening) expect(removed).toHaveBeenCalledWith(type, listener);
    added.mockRestore();
    removed.mockRestore();
  });
});

describe("a double-click", () => {
  const note = "**a** b\n**c** d";
  // Mounted with real time, which the editor needs to hear of focus; the timers are then faked.
  const shown = async () => {
    const ed = await show(note);
    vi.useFakeTimers();
    return ed;
  };
  const view = () => viewIn(root)!;
  const down = (detail: number) => view().contentDOM.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, buttons: 1, detail }));
  const up = (detail: number) => document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, detail }));
  const point = (anchor: number) => view().dispatch({ selection: { anchor }, userEvent: "select.pointer" });

  afterEach(() => vi.useRealTimers());

  it("keeps the same lines open between its two presses", async () => {
    await shown();
    down(1);
    point(2);
    up(1);
    const before = texts().slice(0, 2);
    expect(before).toEqual(["a b", "c d"]);
    vi.advanceTimersByTime(200);
    down(2);
    expect(texts().slice(0, 2)).toEqual(before);
    point(2);
    up(2);
    vi.advanceTimersByTime(200);
    expect(texts().slice(0, 2)).toEqual(before);
    vi.advanceTimersByTime(1000);
    expect(texts().slice(0, 2)).toEqual(["**a** b", "c d"]);
  });

  it("holds through a triple-click, and a single click still reveals its marks later", async () => {
    await shown();
    down(1);
    up(1);
    vi.advanceTimersByTime(200);
    down(2);
    up(2);
    vi.advanceTimersByTime(200);
    down(3);
    point(2);
    expect(texts().slice(0, 2)).toEqual(["a b", "c d"]);
    up(3);
    expect(texts().slice(0, 2)).toEqual(["**a** b", "c d"]);
    down(1);
    point(8);
    expect(texts().slice(0, 2)).toEqual(["**a** b", "c d"]);
    up(1);
    expect(texts().slice(0, 2)).toEqual(["**a** b", "c d"]);
    vi.advanceTimersByTime(1000);
    expect(texts().slice(0, 2)).toEqual(["a b", "**c** d"]);
  });

  it("is over at a key press, before the key is handled", async () => {
    await shown();
    down(1);
    point(2);
    up(1);
    expect(texts()[0]).toBe("a b");
    view().contentDOM.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "x" }));
    expect(texts()[0]).toBe("**a** b");
  });

  it("is not ended by the mouse moving about while it waits", async () => {
    await shown();
    down(1);
    point(2);
    up(1);
    document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, buttons: 0 }));
    expect(texts()[0]).toBe("a b");
  });

  it("is over at a lost window focus, and its timer and listeners go with the editor", async () => {
    const ed = await shown();
    down(1);
    point(2);
    up(1);
    window.dispatchEvent(new Event("blur"));
    expect(texts()[0]).toBe("**a** b");
    const set = vi.spyOn(globalThis, "setTimeout");
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    down(1);
    up(1);
    const removed = vi.spyOn(window, "removeEventListener");
    ed.destroy();
    const types = removed.mock.calls.map(([type]) => type);
    for (const type of ["blur", "dragend", "keydown", "mousemove", "mouseup"]) expect(types).toContain(type);
    // The wait's own timer is cleared, and nothing of it fires after.
    expect(cleared).toHaveBeenCalledWith(set.mock.results[set.mock.calls.findIndex(([, ms]) => ms === 500)].value);
    cleared.mockRestore();
    set.mockRestore();
    removed.mockRestore();
  });
});

describe("tables", () => {
  const table = "|a|b|\n|-|-|\n|1|**2**|";

  it("draws a table", async () => {
    await show(table);
    expect(all(".md-table table th").map((e) => e.textContent)).toEqual(["a", "b"]);
    expect(all(".md-table td").map((e) => e.textContent)).toEqual(["1", "2"]);
    expect(all(".md-table td .md-b").map((e) => e.textContent)).toEqual(["2"]);
  });

  it("keeps empty cells in their columns, with or without outer pipes", async () => {
    await show("a | b | c\n-|-|-\n|| \\| |\nx");
    expect(all(".md-table tr").map((r) => [...r.children].map((c) => c.textContent))).toEqual([
      ["a", "b", "c"],
      ["", "|", ""],
      ["x", "", ""],
    ]);
  });

  it("shows the Markdown while the cursor is in it", async () => {
    await show(table);
    selectIn(root, 8);
    expect(root.querySelector("table")).toBeNull();
    expect(texts().slice(0, 3)).toEqual(table.split("\n"));
  });

  it("lets a wide table's scrollbar be pressed, and is entered by a press above it", async () => {
    await show(table);
    const wrap = root.querySelector<HTMLElement>(".md-table")!;
    // As laid out with a scrollbar under 80 pixels of table: jsdom lays nothing out.
    Object.defineProperty(wrap, "clientHeight", { value: 80 });
    const press = (clientY: number) => {
      const e = new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientY });
      wrap.dispatchEvent(e);
      return e;
    };
    const before = head();
    // Held back from the web view, which would give the table the keyboard; it scrolls all the same.
    expect(press(86).defaultPrevented).toBe(true);
    expect(head()).toBe(before);
    expect(root.querySelector(".md-table")).toBe(wrap);
    expect(press(40).defaultPrevented).toBe(true);
    expect(root.querySelector(".md-table")).toBeNull();
  });

  it("is no stop for Tab, though it scrolls", async () => {
    await show(table);
    expect(root.querySelector(".md-table")!.getAttribute("tabindex")).toBe("-1");
  });

  it("is entered by Arrow Down from above and Arrow Up from below", async () => {
    await show(`x\n${table}\n\ny`);
    selectIn(root, 1);
    expect(root.querySelector("table")).not.toBeNull();
    keyIn(root, { key: "ArrowDown", keyCode: 40 });
    expect(viewIn(root)!.state.doc.lineAt(head()).number).toBe(2);
    expect(root.querySelector("table")).toBeNull();
    selectIn(root, viewIn(root)!.state.doc.line(5).from);
    expect(root.querySelector("table")).not.toBeNull();
    keyIn(root, { key: "ArrowUp", keyCode: 38 });
    expect(viewIn(root)!.state.doc.lineAt(head()).number).toBe(4);
    expect(root.querySelector("table")).toBeNull();
  });

  it("leaves Arrow Down alone while the line above has another row to go to", async () => {
    await show(`xy\n${table}`);
    selectIn(root, 0);
    const view = viewIn(root)!;
    const spy = vi.spyOn(view, "moveVertically").mockReturnValue(EditorSelection.cursor(2));
    keyIn(root, { key: "ArrowDown", keyCode: 40 });
    expect(head()).toBe(2);
    spy.mockRestore();
  });

  it("is entered by a click", async () => {
    await show(table);
    viewIn(root)!.contentDOM.blur();
    await settle();
    root.querySelector("td")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    await settle();
    expect(head()).toBe(0);
    expect(root.querySelector("table")).toBeNull();
    expect(texts()[0]).toBe("|a|b|");
  });
});

describe("what is never made into a page", () => {
  const html = "<img src=x onerror=alert(1)>";

  it("shows raw HTML as text", async () => {
    await show(html);
    expect(root.querySelector("img:not(.cm-widgetBuffer)")).toBeNull();
    expect(texts()[0]).toBe(html);
  });

  it("shows it as text in a table's cell and a box's name", async () => {
    await show(`|${html}|\n|-|\n|${html}|\n\n- [ ] ${html}`);
    expect(root.querySelector("img:not(.cm-widgetBuffer)")).toBeNull();
    expect(root.querySelector("th")!.textContent).toBe(html);
    expect(root.querySelector("td")!.textContent).toBe(html);
    expect(root.querySelector(".md-box")!.getAttribute("aria-label")).toBe(html);
  });

  it("never loads a picture from the web", async () => {
    const load = vi.fn(async () => null);
    await show("![web](https://x.test/a.png)\n\n|![w](https://x.test/b.png)|\n|-|", { load });
    expect(root.querySelector("img:not(.cm-widgetBuffer)")).toBeNull();
    expect(load).not.toHaveBeenCalled();
    expect(texts()[0]).toBe("![web](https://x.test/a.png)");
    expect(root.querySelector("th")!.textContent).toBe("![w](https://x.test/b.png)");
  });
});

describe("pictures", () => {
  const line = "![a *cat*](picture:0123456789abcdef)";

  it("draws one that loads, with its name, and its Markdown under the cursor", async () => {
    const load = vi.fn(async () => ({ url: "data:image/png;base64,AA==", localOnly: false }));
    const ed = await show(line, { load });
    expect(load).toHaveBeenCalledWith("0123456789abcdef");
    const img = root.querySelector<HTMLImageElement>(".md-picture img")!;
    expect([img.getAttribute("src"), img.alt]).toEqual(["data:image/png;base64,AA==", "a *cat*"]);
    root.querySelector(".md-picture")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(head()).toBe(0);
    expect(root.querySelector(".md-picture")).toBeNull();
    expect(texts()[0]).toBe(line);
    expect(ed.value()).toBe(`${line}\n`);
  });

  it("says when one isn't here", async () => {
    await show(line, { load: async () => null });
    expect(root.querySelector(".md-picture")!.textContent).toBe("Picture not here: a *cat*");
  });

  it("says why when a picture's file can't be shown", async () => {
    await show(line, { load: async () => ({ url: "data:image/png;base64,AA==", localOnly: false }) });
    await vi.waitFor(() => expect(root.querySelector(".md-picture img")).not.toBeNull());
    root.querySelector(".md-picture img")!.dispatchEvent(new Event("error"));
    expect(root.querySelector(".md-picture")!.textContent).toBe("Picture not here: a *cat*");
    expect(root.querySelector(".md-picture img")).toBeNull();
  });

  it("says a picture is on this computer only when the relay has no room for it", async () => {
    await show(line, { load: async () => ({ url: "data:image/png;base64,AA==", localOnly: true }) });
    await vi.waitFor(() => expect(root.querySelector(".md-picture img")).not.toBeNull());
    expect(root.querySelector(".md-picture")!.textContent).toBe("On this computer only: the relay's room for pictures is full.");
    expect(root.querySelector<HTMLImageElement>(".md-picture img")!.alt).toBe("a *cat*");
  });

  it("shows the Markdown with nothing to load pictures", async () => {
    await show(line);
    expect(root.querySelector(".md-picture")).toBeNull();
    expect(texts()[0]).toBe(line);
  });
});

describe("opening a note", () => {
  it("shows half-typed Markdown as typed", async () => {
    for (const text of ["![x](picture:", "|a|", "**open"]) {
      await show(text);
      expect(texts()[0]).toBe(text);
    }
  });

  it("never changes its text", async () => {
    const notes = [
      "# Trip",
      "**a** *b* ~~c~~ ==d== `e` [f](https://x.test)",
      "- [ ] milk\n- [x] eggs\n- bread",
      "|a|b|\n|-|-|\n|1|**2**|",
      "<img src=x onerror=alert(1)>",
      "![web](https://x.test/a.png)",
      "![x](picture:",
      "|a|",
      "**open",
      "```js\n**a**\n```",
      "> q\n\n---",
      "- [ ] a\r\n|b|\r\n|-|\r",
    ];
    for (const text of notes) {
      const ed = await show(text);
      expect(ed.value()).toBe(`${text}\n`);
    }
  });
});
