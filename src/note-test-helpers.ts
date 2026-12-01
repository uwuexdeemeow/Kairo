import { EditorView } from "@codemirror/view";

/// Reading and typing into a note's editor in tests: the first editor under `root`.

export function viewIn(root: ParentNode): EditorView | null {
  const el = root.querySelector<HTMLElement>(".cm-editor");
  return el ? EditorView.findFromDOM(el) : null;
}

/// Undefined with no editor there.
export function textIn(root: ParentNode): string | undefined {
  return viewIn(root)?.state.doc.toString();
}

/// The whole text replaced, as the user's typing, the caret left at its end.
export function typeIn(root: ParentNode, text: string): void {
  const view = viewIn(root)!;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length }, userEvent: "input.type" });
}

export function selectIn(root: ParentNode, from: number, to = from): void {
  viewIn(root)!.dispatch({ selection: { anchor: from, head: to } });
}

export function keyIn(root: ParentNode, init: KeyboardEventInit): void {
  viewIn(root)!.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
}

/// What a session's actions need for pictures when a test isn't about them: none kept, none shown.
export const NO_PICTURES = {
  addPicture: async (): Promise<string> => "0000000000000000",
  pictures: { load: async () => null },
  clipboardPicture: async (): Promise<string | null> => null,
};
