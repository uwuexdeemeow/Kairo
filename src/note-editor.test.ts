import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { continueList, mountEditor, toggleBoxAt, wrapSelection } from "./note-editor";
import { keyIn, selectIn, textIn, typeIn, viewIn } from "./note-test-helpers";

describe("lists", () => {
  it("continues a list on Enter", () => {
    expect(continueList("- milk", 6)).toEqual({ text: "- milk\n- ", caret: 9 });
    expect(continueList("  * a", 5)).toEqual({ text: "  * a\n  * ", caret: 10 });
    expect(continueList("1. one", 6)).toEqual({ text: "1. one\n2. ", caret: 10 });
    // A ticked box continues unticked.
    expect(continueList("- [x] done", 10)).toEqual({ text: "- [x] done\n- [ ] ", caret: 17 });
  });

  it("ends the list on an empty item, and leaves other lines alone", () => {
    expect(continueList("- a\n- ", 6)).toEqual({ text: "- a\n", caret: 4 });
    expect(continueList("- [ ] ", 6)).toEqual({ text: "", caret: 0 });
    expect(continueList("plain", 5)).toBeNull();
  });

  it("splits an item when Enter comes mid-line", () => {
    expect(continueList("- milk eggs", 7)).toEqual({ text: "- milk \n- eggs", caret: 10 });
  });

  it("ticks a box only from inside its brackets", () => {
    expect(toggleBoxAt("- [ ] milk", 3)).toBe("- [x] milk");
    expect(toggleBoxAt("a\n- [x] eggs", 5)).toBe("a\n- [ ] eggs");
    expect(toggleBoxAt("- [ ] milk", 8)).toBeNull();
    expect(toggleBoxAt("milk [ ]", 6)).toBeNull();
  });

  it("wraps the selection for bold, or leaves the caret between marks", () => {
    expect(wrapSelection("a b c", 2, 3, "**")).toEqual({ text: "a **b** c", start: 4, end: 5 });
    expect(wrapSelection("ab", 1, 1, "*")).toEqual({ text: "a**b", start: 2, end: 2 });
  });
});

describe("the editor", () => {
  let root: HTMLElement;
  beforeEach(() => {
    document.body.innerHTML = `<div id="root"></div>`;
    root = document.getElementById("root")!;
  });

  const content = () => viewIn(root)!.contentDOM;
  const selection = () => {
    const { from, to } = viewIn(root)!.state.selection.main;
    return [from, to];
  };

  it("shows the text and reports typing", () => {
    const changed = vi.fn();
    const ed = mountEditor(root, "# Plan", changed);
    expect(textIn(root)).toBe("# Plan");
    typeIn(root, "# Plan\n**x**");
    expect(changed).toHaveBeenCalledWith("# Plan\n**x**");
    ed.set("other");
    expect(ed.value()).toBe("other");
    // Setting it from outside isn't typing.
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("shows a prompt only when it's given one", () => {
    mountEditor(root, "", () => {}, "# A title");
    expect(root.querySelector(".cm-placeholder")!.textContent).toBe("# A title");
    mountEditor(root, "", () => {});
    expect(root.querySelector(".cm-placeholder")).toBeNull();
  });

  it("keeps the caret where it was when the text is set from outside", () => {
    const ed = mountEditor(root, "- [ ] milk\n- [ ] eggs", () => {});
    selectIn(root, 4);
    ed.set("- [x] milk\n- [ ] eggs");
    expect(selection()).toEqual([4, 4]);
    // Past the end of a shorter text, it goes to the end.
    selectIn(root, 20);
    ed.set("short");
    expect(selection()).toEqual([5, 5]);
  });

  it("continues lists on Enter and ticks boxes on click", () => {
    const changed = vi.fn();
    mountEditor(root, "- [ ] milk", changed);
    selectIn(root, 10);
    keyIn(root, { key: "Enter" });
    expect(textIn(root)).toBe("- [ ] milk\n- [ ] ");
    selectIn(root, 3);
    content().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(textIn(root)).toBe("- [x] milk\n- [ ] ");
    expect(changed).toHaveBeenLastCalledWith("- [x] milk\n- [ ] ");
  });

  it("makes the selection bold with Ctrl+B", () => {
    mountEditor(root, "a b", () => {});
    selectIn(root, 2, 3);
    keyIn(root, { key: "b", ctrlKey: true });
    expect(textIn(root)).toBe("a **b**");
    expect(selection()).toEqual([4, 5]);
  });

  it("makes the selection italic with Ctrl+I", () => {
    mountEditor(root, "a b", () => {});
    selectIn(root, 2, 3);
    keyIn(root, { key: "i", ctrlKey: true });
    expect(textIn(root)).toBe("a *b*");
  });

  it("leaves the text unchanged on open", () => {
    const text = "# T\r\n\t- [ ] a  \n\n";
    const changed = vi.fn();
    const ed = mountEditor(root, text, changed);
    expect(ed.value()).toBe(text);
    expect(changed).not.toHaveBeenCalled();
  });

  it("does not undo a text set from outside", () => {
    const ed = mountEditor(root, "one", () => {});
    typeIn(root, "one two");
    ed.set("zero one two");
    keyIn(root, { key: "z", ctrlKey: true });
    expect(ed.value()).toBe("zero one");
  });

  it("holds 100,000 characters at most", () => {
    const ed = mountEditor(root, "", () => {});
    typeIn(root, "x".repeat(100_050));
    expect(ed.value().length).toBe(100_000);
  });

  it("cuts only what's typed at the limit, never half a character", () => {
    const full = "a".repeat(99_997) + "end";
    const ed = mountEditor(root, full, () => {});
    selectIn(root, 0);
    ed.insert("more");
    expect(ed.value()).toBe(full);
    ed.set("a".repeat(99_999));
    selectIn(root, 99_999);
    ed.insert("\u{1F600}");
    expect(ed.value()).toBe("a".repeat(99_999));
  });

  it("inserts at the cursor as typing, which undo takes back", () => {
    const changed = vi.fn();
    const ed = mountEditor(root, "ac", changed);
    selectIn(root, 1);
    ed.insert("b");
    expect(ed.value()).toBe("abc");
    expect(selection()).toEqual([2, 2]);
    expect(changed).toHaveBeenLastCalledWith("abc");
    keyIn(root, { key: "z", ctrlKey: true });
    expect(ed.value()).toBe("ac");
  });

  it("pastes Windows line ends as plain ones", () => {
    const ed = mountEditor(root, "", () => {});
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => "a\r\nb\rc", files: [] } });
    content().dispatchEvent(paste);
    expect(ed.value()).toBe("a\nb\nc");
  });

  it("ends a list on an empty item", () => {
    const ed = mountEditor(root, "- a\n- ", () => {});
    selectIn(root, 6);
    keyIn(root, { key: "Enter" });
    expect(ed.value()).toBe("- a\n");
  });

  it("ticks the box on the cursor's line with Ctrl+Enter", () => {
    const ed = mountEditor(root, "- [ ] a", () => {});
    selectIn(root, 7);
    keyIn(root, { key: "Enter", ctrlKey: true });
    expect(ed.value()).toBe("- [x] a");
    expect(selection()).toEqual([7, 7]);
    keyIn(root, { key: "z", ctrlKey: true });
    expect(ed.value()).toBe("- [ ] a");
  });

  it("ticks a box on a line that ends in a Windows line end", () => {
    const ed = mountEditor(root, "- [ ] a\r\nb", () => {});
    selectIn(root, 7);
    keyIn(root, { key: "Enter", ctrlKey: true });
    expect(ed.value()).toBe("- [x] a\r\nb");
  });

  it("starts the cursor's line with a box, once", () => {
    const ed = mountEditor(root, "a\nmilk", () => {});
    selectIn(root, 4);
    ed.box();
    ed.box();
    expect(ed.value()).toBe("a\n- [ ] milk");
    expect(selection()).toEqual([10, 10]);
  });

  it("is a spell-checked text box named Note until it's given another name", () => {
    const ed = mountEditor(root, "", () => {});
    expect(content().getAttribute("role")).toBe("textbox");
    expect(content().getAttribute("aria-label")).toBe("Note");
    expect(content().getAttribute("spellcheck")).toBe("true");
    expect(content().getAttribute("autocorrect")).toBe("on");
    ed.label("Note: Plan");
    expect(content().getAttribute("aria-label")).toBe("Note: Plan");
  });

  it("lets Tab leave", () => {
    const ed = mountEditor(root, "- a", () => {});
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    content().dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(ed.value()).toBe("- a");
  });

  it("takes extensions of the caller's", () => {
    mountEditor(root, "", () => {}, "", [EditorView.contentAttributes.of({ "data-extra": "yes" })]);
    expect(content().getAttribute("data-extra")).toBe("yes");
  });
});
