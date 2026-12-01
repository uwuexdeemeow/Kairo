# Formatting notes with pictures: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ledger's notes format as you type, hold pictures, and have a font, text size and paper colour each.

**Architecture:** CodeMirror 6 replaces the textarea inside `mountEditor`, keeping its interface, with a decoration layer of our own over the unchanged Markdown text. Pictures are content-addressed blobs in a new table, referred to from the text and shared as one file each. Style is three columns on `notebook`, carried in the note's sync file.

**Tech Stack:** TypeScript, Vitest (jsdom), CodeMirror 6, Rust, rusqlite, Tauri 2.

**Spec:** `docs/superpowers/specs/2026-12-01-note-editor-design.md`

## Global Constraints

- New packages only: `@codemirror/state` 6.7.6, `@codemirror/view` 6.44.2, `@codemirror/commands` 6.11.2, `@codemirror/language` 6.13.1, `@codemirror/lang-markdown` 6.5.3, `@lezer/markdown` 1.8.3, pinned exactly. No new Rust crate.
- Import `markdownLanguage` / `markdownKeymap`; never call or import `markdown()`.
- The note code grows by at most 120 KB gzip; only the Notes view and the pop-out load it.
- Opening a note never changes its text. A keystroke stays under 16 ms at 100,000 characters.
- A note holds at most 100,000 characters. A picture holds at most 500 KB (512,000 bytes), longest side 1600 px when redrawn. PNG, JPEG, GIF, WebP only.
- Pictures use at most 35 MB (36,700,160 bytes) on the relay; a synced folder has no limit.
- An unused picture is deleted after 30 days. No new thread.
- Web addresses are never loaded; links don't open; raw HTML shows as text.
- Windows, macOS and Linux. WCAG 2.2 AA in both themes. Colours from DESIGN.md tokens.
- Never start focus sessions in a running copy; ask before any test that takes over the screen.
- Commit to `main`; don't push or release unless the owner says. Commit messages are plain sentences, as in `git log`, with the session's attribution line.

## Review Focus

1. A paste carrying both text and a picture (from a web page or Word) pastes the text. (Task 5)
2. A picture still being shrunk when another note is opened never lands in that other note. (Task 5)
3. Undo after a newer text arrives from the other window or computer undoes only what was typed here. (Task 1)
4. Half-typed Markdown (`![x](picture:`, a one-line table, an unclosed `**`) shows as text with no error. (Task 2)
5. A half-written or damaged picture file in a synced folder is not stored, and is tried again. (Task 6)

## Files

| File | Holds |
|---|---|
| `src/note-editor.ts` | Mounting CodeMirror, keys, the cap, the `Editor` interface |
| `src/note-preview.ts` (new) | What is drawn and hidden: marks, boxes, tables, pictures |
| `src/note-pictures.ts` (new) | Checking, shrinking and inserting a picture |
| `src/note-style.ts` (new) | The Style control |
| `src/note-test-helpers.ts` (new) | Reading and typing into an editor in tests |
| `src-tauri/src/note_pictures.rs` (new) | Storing, sweeping and sharing pictures |

---

## Step 1: the editor

### Task 1: CodeMirror inside `mountEditor`

**Files:**
- Modify: `package.json`, `package-lock.json`, `src/note-editor.ts`, `src/note-session.ts:180`, `src/test-setup.ts`
- Create: `src/note-test-helpers.ts`
- Test: `src/note-editor.test.ts`, `src/note-session.test.ts`, `src/note-popout.test.ts`, `src/ledger-notes.test.ts`

**Interfaces:**
- Produces: `mountEditor(root: HTMLElement, text: string, onChange: (text: string) => void, prompt?: string, extensions?: Extension[]): Editor`
- `Editor`: `el`, `set(text)`, `value()`, `focus()`, `wrap(mark)`, `box()` as now, plus `label(name: string): void` (the content's `aria-label`, "Note" until set) and `insert(text: string): void` (at the cursor, as typed).
- `toggleBoxAt` and `wrapSelection` stay exported and unchanged; `continueList` stays and backs the Enter key. `highlight` and its CSS classes are removed.
- Helpers: `viewIn(root: ParentNode): EditorView | null`, `textIn(root: ParentNode): string | undefined`, `typeIn(root: ParentNode, text: string): void` (replaces the whole document as user input), `selectIn(root: ParentNode, from: number, to?: number): void`, `keyIn(root: ParentNode, init: KeyboardEventInit): void`.

- [ ] **Step 1:** `npm install --save-exact @codemirror/state@6.7.6 @codemirror/view@6.44.2 @codemirror/commands@6.11.2 @codemirror/language@6.13.1 @codemirror/lang-markdown@6.5.3 @lezer/markdown@1.8.3`
- [ ] **Step 2: Write the failing tests.** Rewrite `describe("the editor")` with the helpers, keeping its five cases (typing reported and `set` not reported; prompt; cursor kept on `set`, clamped to a shorter text; Enter continues a list and a click on a box ticks it; Ctrl+B gives `a **b**`). Add:

```ts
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
it("ends a list on an empty item", () => { /* "- a\n- ", cursor at end, Enter → "- a\n" */ });
it("ticks the box on the cursor's line with Ctrl+Enter", () => { /* "- [ ] a" → "- [x] a" → undo → "- [ ] a" */ });
it("lets Tab leave", () => { /* keydown Tab is not defaultPrevented and the text is unchanged */ });
```

- [ ] **Step 3:** `npx vitest run src/note-editor.test.ts` — expected: FAIL (helpers and behaviour missing).
- [ ] **Step 4: Implement.** `EditorState.lineSeparator` must keep `\r\n` text byte for byte (set it to `"\n"` so `\r` stays in the line). `set` dispatches only the differing middle (the head/tail comparison `replace` uses now) with `Transaction.addToHistory.of(false)` and does not call `onChange`. The cap is an `EditorState.transactionFilter` that trims the insertion. Keys, in this order: Enter (`continueList`), Mod-b, Mod-i, Mod-Enter, `markdownKeymap`, `defaultKeymap`, `historyKeymap`; no `indentWithTab`. Content attributes: `spellcheck="true"`, `autocorrect="on"`. In `test-setup.ts` give `Range.prototype` empty `getClientRects` and `getBoundingClientRect`, which jsdom lacks.
- [ ] **Step 5:** Move the other three test files from `textarea` to the helpers without changing what they assert; `note-session.ts` calls `editor.label(...)`. Check `typingIn` in `ledger.ts:723` and `typing` in `undo.ts:36` treat the editor as typing (it is `contenteditable`); add a test in `undo.test.ts` for a focused `.cm-content`.
- [ ] **Step 6:** `npm test` and `npm run build` — expected: all pass.
- [ ] **Step 7:** Commit: "Ledger's notes are edited with CodeMirror"

### Task 2: What a note draws

**Files:**
- Create: `src/note-preview.ts`, `src/note-preview.test.ts`
- Modify: `src/note-editor.ts`

**Interfaces:**
- Consumes: `mountEditor(..., extensions)`.
- Produces: `notePreviewExtensions(pictures?: Pictures): Extension` and `type Pictures = { load(id: string): Promise<{ url: string; localOnly: boolean } | null> }`. `mountEditor` includes it by default.
- Classes: lines `md-h md-h1`…`md-h6`, `md-quote`, `md-codeline`; spans `md-b`, `md-i`, `md-s`, `md-hl`, `md-c`, `md-link`, `md-done-text`; widgets `md-box` (an `input type=checkbox` labelled with its line's text), `md-bullet`, `md-rule`, `md-table`, `md-picture`.

- [ ] **Step 1: Write the failing tests**, each mounting a text, focusing, putting the cursor on a last empty line, and asserting on the DOM:
  - `"# Trip"` → line has `md-h1`, text `Trip`; cursor on it → text `# Trip`; editor blurred → `Trip` wherever the cursor is.
  - `"**a** *b* ~~c~~ ==d== \`e\` [f](https://x.test)"` → each class, no marks, no `a[href]`.
  - `"- [ ] milk\n- [x] eggs\n- bread"` → two checkboxes, no dashes on those lines; third line has `md-bullet`; clicking the first gives `- [x] milk`.
  - `"|a|b|\n|-|-|\n|1|**2**|"` → a `table` with `th` a, b and bold 2; cursor inside → the Markdown, no table.
  - `"<img src=x onerror=alert(1)>"` and a table cell holding the same → shown as text, no `img`.
  - `"![web](https://x.test/a.png)"` → no `img`.
  - Review Focus 4: `"![x](picture:"`, `"|a|"`, `"**open"` mount without error and show as typed.
  - A fenced code block → its lines have `md-codeline` and nothing inside is formatted.
  - Arrow Down from the line above a table puts the cursor in it and shows the Markdown; so does a click on the table.
  - Opening each of the above leaves `value()` unchanged.
- [ ] **Step 2:** `npx vitest run src/note-preview.test.ts` — expected: FAIL.
- [ ] **Step 3: Implement.** A `StateField` of decorations (tables replace whole blocks, which a view plugin may not), rebuilt on document, selection, parse or focus change. Highlight is an inline parser added to `markdownLanguage.parser`, with its delimiter type an object:

```ts
const MARKER = { resolve: "Highlight", mark: "HighlightMark" };
// parse: on "==", cx.addDelimiter(MARKER, pos, pos + 2, nextIsNotSpace, previousIsNotSpace)
```

  Marks are hidden by lezer node name (`HeaderMark`, `EmphasisMark`, `CodeMark`, `StrikethroughMark`, `HighlightMark`, `QuoteMark`, `LinkMark`, and `URL` inside a `Link`), taking the space after `#` and `>`. Table cells are built with `textContent` and elements only, never `innerHTML`. If a rebuild of the whole tree breaks the 16 ms limit in Task 3's measure, limit line and inline decorations to `view.visibleRanges`.
- [ ] **Step 4:** `npm test` — expected: PASS.
- [ ] **Step 5:** Commit: "A note formats as it's typed"

### Task 3: The look, the papers and the measure

**Files:**
- Modify: `src/styles.css` (the "Ledger's note editor", "Ledger as a notebook", paper and `.popout` editor rules), `docs/device-checklist.md`
- Create: `src/note-speed.test.ts`

- [ ] **Step 1: Write the failing test:** mount a 100,000-character note of headings, bold, links and task lines; type 40 characters in the middle; the median time per dispatch is under 50 ms (jsdom is slower than a real view; the 16 ms limit is checked in Step 4).
- [ ] **Step 2:** Restyle on the `.cm-*` and `md-*` classes and delete the `.note-layer` and `.note-text` rules. Geist Mono stays the font; headings 1.6, 1.35, 1.15, 1, 1, 1 times the text size. Line height stays `--note-line` (20.8px Ledger, 19.2px pop-out); headings take two lines. Each paper's ruling, dots or grid is a background on `.cm-line`, so it restarts under every line. Selection, cursor, placeholder, focus ring, margin rule, scrolling and the narrow window behave as now.
- [ ] **Step 3:** `npm test && npm run build` — expected: PASS.
- [ ] **Step 4: Measure.** Record the gzip size of the chunks Ledger's Notes and `note.html` load, now and in a build of the commit before Task 1 (made in a temporary worktree): growth at most 122,880 bytes. In headless Edge against a built page, median keystroke at 100,000 characters under 16 ms. Write both figures into the spec under "What the test showed".
- [ ] **Step 5:** Add a "Notes: formatting as you type" section to `docs/device-checklist.md`: each system; input method; screen reader; both themes on all four papers; pop-out; narrow window; memory with Ledger and pop-out open before and after.
- [ ] **Step 6:** Commit: "Notes draw headings, boxes and tables on their paper"

---

## Step 2: pictures

### Task 4: Keeping pictures

**Files:**
- Create: `src-tauri/src/note_pictures.rs`
- Modify: `src-tauri/src/db.rs`, `lib.rs`, `commands.rs`, `notebook.rs` (`title_of`), `backup.rs` (`RESTORED`), `src/api.ts`

**Interfaces:**
- Table `note_pictures(id TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL, added_ms INTEGER NOT NULL, unused_ms INTEGER, held INTEGER NOT NULL DEFAULT 0)`.
- `pub const MAX_BYTES: usize = 512_000;`
- `kind_of(bytes: &[u8]) -> Option<&'static str>` (by leading bytes), `id_for(bytes: &[u8]) -> String` (16 hex of SHA-256), `add(conn, bytes, now) -> Result<String, String>`, `get(conn, id) -> rusqlite::Result<Option<Picture>>` with `Picture { mime: String, bytes: Vec<u8>, held: bool }`, `referenced(conn) -> rusqlite::Result<HashSet<String>>` (ids after `](picture:` in notes not deleted), `sweep(conn, now) -> rusqlite::Result<Vec<String>>`.
- Commands: `add_note_picture(data: String /* base64 */) -> String`, `note_picture(id) -> Option<{ url, localOnly }>` (a `data:` URL), `clipboard_picture() -> Option<String>` (base64 PNG, through `clipboard::encode_png`).
- API: `addNotePicture(data)`, `notePicture(id)`, `clipboardPicture()`.

- [ ] **Step 1: Write the failing tests** in `note_pictures.rs`: `kinds_are_told_by_their_first_bytes` (the four accepted; `<svg` and empty refused); `the_same_picture_is_stored_once`; `too_big_a_picture_is_refused` (512,001 bytes); `an_unused_picture_goes_after_30_days` (kept at 30 days less 1 ms, gone at 30 days); `a_picture_used_again_starts_its_days_afresh`; `a_deleted_notes_pictures_become_unused`. In `notebook.rs`: `a_title_passes_over_picture_lines` (`"![a](picture:0123456789abcdef)\nPlan"` → "Plan"; only pictures → "New note"). In `backup.rs`: pictures come back, and a backup without the table keeps those here.
- [ ] **Step 2:** `cargo test --manifest-path src-tauri/Cargo.toml note_pictures notebook backup` — expected: FAIL.
- [ ] **Step 3: Implement.** `sweep` runs from `get_notes` at most once a day per run of Kairo (a static of the last time).
- [ ] **Step 4:** `cargo test --manifest-path src-tauri/Cargo.toml` — expected: PASS.
- [ ] **Step 5:** Commit: "Kairo keeps a note's pictures"

### Task 5: Adding and showing pictures

**Files:**
- Create: `src/note-pictures.ts`, `src/note-pictures.test.ts`
- Modify: `src/note-preview.ts`, `src/note-session.ts`, `src/ledger-notes.ts` (`notePreview`), `src/note-popout.ts`, `src/ledger.ts`, `src/note-window.ts`, `src-tauri/src/note_window.rs`, `src/styles.css`, `docs/device-checklist.md`

**Interfaces:**
- Consumes: Task 4's API, `Editor.insert`, `Pictures`.
- Produces: `fit(file: Blob, redraw?: Redraw): Promise<{ ok: true; data: string } | { ok: false; why: string }>` where `type Redraw = (file: Blob, side: number, quality: number) => Promise<Blob>`; `pictureLine(name: string, id: string): string` giving `![name](picture:id)` with `[]()` and line breaks taken out of the name, "picture" if empty.
- `SessionActions` gains `addPicture(data: string): Promise<string>`, `pictures: Pictures`, `clipboardPicture(): Promise<string | null>`. `NoteSession` gains `addPictures(files: Blob[]): Promise<void>`.
- Exact messages: "That isn't a PNG, JPEG, GIF or WebP picture." · "That picture couldn't be added." · "On this computer only: the relay's room for pictures is full." · missing: "Picture not here: <name>".

- [ ] **Step 1: Write the failing tests:** a file of 512,000 bytes is passed through untouched; a larger one calls `redraw(file, 1600, 0.85)`, then quality 0.7, 0.5, then sides 1200, 800 at 0.5 until it fits, else "That picture couldn't be added."; SVG refused; paste with a picture inserts one line of its own at the cursor; paste with text and a picture inserts the text only (Review Focus 1); two dropped files give two lines in order; closing the session before `addPicture` answers changes no text anywhere (Review Focus 2); `notePreview("T\n![a](picture:0123456789abcdef)")` is "Picture"; `wordCount` ignores picture lines; the preview shows `img` with `alt` for a loaded picture, the missing box otherwise, and the relay message when `localOnly`; the **Picture** button (`noteTool("picture", "Add a picture", …)`) opens a file input accepting the four types.
- [ ] **Step 2:** `npx vitest run src/note-pictures.test.ts` — expected: FAIL.
- [ ] **Step 3: Implement.** The default `Redraw` draws to a canvas on white and exports JPEG. When a paste event has neither text nor files on Linux, ask `clipboardPicture()`. Loaded URLs are cached per mounted editor; images call `view.requestMeasure()` on load. Both windows must receive file drops: the `kairo` window already has `dragDropEnabled: false`, and `note_window.rs` has `takes_files: false`, which disables Tauri's handler; confirm both by test or by reading, and change nothing if so.
- [ ] **Step 4:** `npm test && npm run build` — expected: PASS.
- [ ] **Step 5:** Add the checklist section "Notes: pictures" (paste a screenshot, copy from a browser, drop, choose, a large photo, each system, both windows, backup and restore).
- [ ] **Step 6:** Commit: "Pictures can be pasted, dropped or chosen into a note"

### Task 6: Sharing pictures

**Files:**
- Modify: `src-tauri/src/note_pictures.rs`, `sync/store.rs`, `sync/relay.rs`, `sync/mod.rs` (`run_with` and tests)

**Interfaces:**
- `Store::picture_room(&self) -> Option<u64>`, `None` by default, `Some(36_700_160)` for `RelayStore`; `MemStore` gains a setter for it and a way to make one name's `put` or `get` fail.
- `note_pictures::sync(conn, store, listing, me, now) -> Result<bool, String>`; true when a picture arrived or `held` changed. File name `picture-<id>`, the raw bytes.

- [ ] **Step 1: Write the failing tests:** `a_picture_reaches_the_other_computer`; `only_one_copy_stays_listed` (two upload; the larger computer id removes its own); `another_computer_uploads_when_the_uploader_leaves`; `only_referred_pictures_are_downloaded`; `a_swept_picture_takes_its_file_with_it`; `a_note_arriving_first_gets_its_picture_next_round`; `a_full_relay_holds_the_newest_back` (oldest added go first; `held` set, cleared when room returns); `a_picture_that_fails_stops_nothing` (notes still arrive and leave); `a_damaged_file_is_left_and_tried_again` (Review Focus 5: bytes whose `id_for` differs are not stored); `an_old_kairo_leaves_picture_files_alone` (a round of day, choice and note reading ignores `picture-*` names and deletes none of another's).
- [ ] **Step 2:** `cargo test --manifest-path src-tauri/Cargo.toml sync` — expected: FAIL.
- [ ] **Step 3: Implement** in this order within a round: `sweep`; download referred, listed, missing ones (check id and kind); count room as the sizes held here of every listed id; upload referred unlisted ones by `added_ms` while they fit; delete own files that a smaller computer id also lists, or that are no longer held here. `run_with` calls it after `notebook::sync` and returns its error after the others'.
- [ ] **Step 4:** `cargo test --manifest-path src-tauri/Cargo.toml` — expected: PASS.
- [ ] **Step 5:** Add the two-computer checklist steps; commit: "A note's pictures reach linked computers"

---

## Step 3: style

### Task 7: Font, size and paper colour

**Files:**
- Create: `src/note-style.ts`, `src/note-style.test.ts`
- Modify: `src-tauri/src/db.rs`, `notebook.rs`, `commands.rs`, `lib.rs`, `src/api.ts`, `src/note-session.ts`, `src/ledger-notes.ts`, `src/note-popout.ts`, `src/ledger.ts`, `src/note-window.ts`, `src/styles.css`, `DESIGN.md`, `docs/device-checklist.md`

**Interfaces:**
- Columns `notebook.font` (`'mono'` | `sans` | `serif`), `notebook.size` (`small` | `'medium'` | `large`), `notebook.tint` (`'usual'` | `cream` | `sage` | `sky` | `rose`), `NOT NULL`, defaults as quoted. An unknown value reads as the default.
- `notebook::set_style(conn, id, font, size, tint, now)`; command `set_note_style`; `api.setNoteStyle(id, style)`; `type NoteStyle = { font; size; tint }`; `Note` gains the three fields.
- `NoteFile` gains `font`, `size`, `tint` as `Option<String>` with `#[serde(default)]`; an absent one keeps this computer's value.
- `mountStyle(get: () => NoteStyle, set: (s: NoteStyle) => void): { el: HTMLElement; show(): void }`: a "Style" button opening a panel of three labelled selects (Font, Text size, Paper colour); Esc closes and returns to the button. `NoteSession.style: HTMLElement` sits after `paper` in both bars.
- The editor box carries `data-font`, `data-size`, `data-tint`.

- [ ] **Step 1: Write the failing tests.** Rust: `a_notes_style_reaches_the_other_computer`; `a_file_without_style_leaves_it` (a newer change lacking the fields updates the body, keeps font `serif`); `an_unknown_style_reads_as_usual`; style is a change, not an edit (`edited_ms` unchanged). Vitest: the three data attributes follow the note and a newer copy; choosing calls `setNoteStyle` once; a failed save puts the old choice back (as Paper does); Esc and focus.
- [ ] **Step 2:** run both suites — expected: FAIL.
- [ ] **Step 3: Implement.** Fonts are the bundled variables (`--mono`, `--sans`, `--display`). Text sizes 12, 13, 15px in Ledger and 11, 12, 14px in the pop-out, with `--note-line` at 1.6 times. Each colour gets a light and a dark value in `DESIGN.md`; check ink, faint marks, links and highlight on each at 4.5:1 with a test that computes the ratios.
- [ ] **Step 4:** `npm test && npm run build && cargo test --manifest-path src-tauri/Cargo.toml` — expected: PASS.
- [ ] **Step 5:** Add the checklist section "Notes: style"; commit: "A note has a font, text size and paper colour of its own"
