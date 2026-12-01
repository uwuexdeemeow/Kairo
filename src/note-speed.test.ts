import { forceParsing } from "@codemirror/language";
import { afterEach, expect, it } from "vitest";
import { mountEditor, type Editor } from "./note-editor";
import { selectIn, viewIn } from "./note-test-helpers";

// jsdom is slower than a web view, and busier beside other tests: this catches a keystroke grown
// many times dearer. The 16 ms a keystroke may take is measured in a real view, by hand.

const BLOCK = "## Day\n\nThe **ferry** leaves from [the pier](https://x.test/pier) at nine.\n- [ ] book **two** seats\n- [x] pack\n\n";

let ed: Editor;
afterEach(() => ed.destroy());

it("keeps a keystroke quick in a note at its longest", () => {
  const root = document.body.appendChild(document.createElement("div"));
  // Room left for what's typed.
  const text = BLOCK.repeat(Math.ceil(100_000 / BLOCK.length)).slice(0, 99_900);
  ed = mountEditor(root, text, () => {});
  const view = viewIn(root)!;
  forceParsing(view, text.length, 20_000);
  view.focus();
  let at = text.indexOf("ferry", 50_000);
  selectIn(root, at);
  const times: number[] = [];
  for (let i = 0; i < 40; i++, at++) {
    const start = performance.now();
    view.dispatch({ changes: { from: at, insert: "a" }, selection: { anchor: at + 1 }, userEvent: "input.type" });
    times.push(performance.now() - start);
  }
  expect(view.state.doc.length).toBe(text.length + 40);
  const median = times.sort((a, b) => a - b)[20];
  expect(median).toBeLessThan(50);
}, 60_000);
