# Notes that format as you type, with pictures

## Intent

The owner found plain Markdown "good enough for a start" and wants more customisability and
pictures in Ledger's notes. A note should look finished while it is being written, stay plain
Markdown underneath, and cost Kairo as little weight as that allows.

The owner chose the approach and accepted the added size. What "customisability" covers was not
spelled out by them: everything under **Style** is proposed. Calls marked **(my call)** have not
been discussed.

## Goals

- One view: Markdown draws as headings, emphasis, pictures and tick boxes while typing.
- Pictures in notes, on every linked computer and in backups.
- A font, text size and paper colour for each note.
- Windows, macOS and Linux.

## Not goals

- A separate Write and Read view.
- Colouring single words, custom themes or the user's own fonts.
- Files other than pictures, drawing on pictures, resizing them by hand, text search inside them.
- Loading pictures from the web, opening links from a note, folders, tags, history or export.

It has failed if opening a note changes its text, if typing is lost or garbled, if a note's text
stops syncing because of pictures, or if Kairo idling in the tray gets heavier.

## Approaches

| Approach | For | Against |
|---|---|---|
| Strip of pictures under the note | Smallest | No pictures in the text, little new styling |
| Write and Read views | No library, safe editing | Pictures only seen after switching |
| **Format as you type (chosen)** | One view, like Obsidian | Needs an editor library, or much risky code |

| Editor | For | Against |
|---|---|---|
| **CodeMirror 6 (chosen)** | Handles undo, input methods and the cursor; text stays Markdown | Adds weight; the formatting layer is ours |
| TipTap or Milkdown | More rich editing ready-made | Converts to its own format and can rewrite the Markdown |
| Our own | Smallest | Most work, likeliest to lose or garble text |

## What the test showed

A throwaway test on Windows (Edge, headless; not part of the repo), CodeMirror 6.

- Library and formatting code: 316 KB minified, 104 KB gzip, 90 KB brotli. Kairo's built page
  code was 309 KB, 110 KB gzip. The installer should grow by about 90 KB (not built).
- `markdown()` from `@codemirror/lang-markdown` pulls in HTML, CSS and JavaScript parsing:
  175 KB gzip for the library alone against 103 KB with `markdownLanguage` only.
- Passed: opening left the text unchanged; ticking, undo and list continuation; simulated
  Japanese input; exposed as a text box named "Note".
- A keystroke took about 2 ms at 10,000 characters and 10 ms (13 ms slow) at 100,000, rebuilding
  every decoration each time.
- A text-heavy 1600 px picture was about 500 KB as JPEG at quality 0.7.
- Not tried: macOS, Linux, memory, a real screen reader, real pasting or dropping.

Measured again on the built editor, 2 December 2026 (Windows, Edge 158, headless):

- Size, gzip, JavaScript and CSS against the commit before the editor: Ledger with Notes shown
  grew by 107,179 bytes and the pop-out by 106,468, within the 122,880 allowed. Ledger now loads
  the note code only when Notes is shown, so opening it loads 4,654 bytes less than before the
  editor.
- Speed, in a note of 99,700 characters of dense Markdown, median in Ledger's size: drawing every
  decoration again on each change took 17.4 ms a keystroke and 13.5 ms an arrow up or down.
  Drawing only the lines in sight (tables still from the whole note), and nothing for a cursor
  that stays on its lines, took 5.2 ms and 2.3 ms; 0.7 ms along a line. The pop-out: 3.7 ms and
  1.8 ms. These leave out painting; with it, the main thread's mean was under 8 ms a key.
- A note that is one huge paragraph (one line of 100,000 characters, or about 98,000 of lines
  with no blank line between them) takes about 25 to 35 ms a keystroke.

## The editor

- Packages: `@codemirror/state`, `view`, `commands`, `language`, `lang-markdown` and
  `@lezer/markdown`, versions pinned. Use `markdownLanguage` and `markdownKeymap`; never
  `markdown()`.
- Loaded only by the Notes view and the pop-out. The note code may grow by at most 120 KB gzip;
  measure it in the build.
- It replaces the inside of `mountEditor` and keeps its interface (`set`, `value`, `focus`,
  `wrap`, `box`), so saving, retrying and the two windows work as now. The textarea, the painted
  copy behind it and their styles go.
- Drawn: headings 1 to 6 at their own sizes, bold, italic, strikethrough, `==highlight==`, inline
  code and code blocks, quotes, dividers, links, bullet, numbered and task lists, tables, pictures.
  Raw HTML shows as text.
- Marks show on the lines holding the cursor or selection while the editor has focus; elsewhere
  they are hidden. A table or picture shows its Markdown when the cursor is on it, reached by
  arrow keys or a click.
- A task line shows its box without the dash. A click ticks it, and so does Ctrl/⌘+Enter on its
  line **(my call)**. Both undo.
- Kept as now: Enter continues and ends lists, Ctrl/⌘+B and I, the 100,000 character cap and its
  message, the prompt in an empty note, spell check, the footer.
- Tab leaves the editor, as now.
- A newer text from elsewhere changes only what differs, keeps the cursor, and does not enter
  undo.
- The editor keeps the label "Note"; pictures carry their text for screen readers.

## Pictures

**Adding.** Paste, drop onto the note, or a **Picture** button that opens the system's file
chooser. In both windows. It goes in at the cursor on a line of its own as
`![name](picture:<id>)`.

- PNG, JPEG, GIF and WebP. Anything else, SVG included, is refused with a line saying why.
- A file of 500 KB or less is kept as it is **(my call)**. A larger one is redrawn by the page:
  longest side 1600 px at most, JPEG, quality stepped down (then size) until it fits. This drops
  animation, and transparency becomes white.
- On Linux, if the web view gives no picture on paste, Kairo reads the clipboard itself, as the
  clipboard history does.
- Dropping needs Tauri's own drag handling off in both windows.

**Showing.** As wide as the text at most, never enlarged. A picture not here yet, or gone, shows
a box saying so with its name. Web addresses are never loaded. The note list's preview says
"Picture" for a reference, and a note's title skips lines that are only pictures.

**Keeping.** A table `note_pictures`: id (16 hex of the content's SHA-256, so the same picture is
stored once), type, bytes, added and unused-since times. Added to what a backup restores; a backup
from before it still restores.

**Removing (my call).** A picture no note refers to is deleted after 30 days, long enough for
undo, conflicted copies and a note that arrives late. Checked during use, with no new thread.

**Syncing.**

- One file per picture, `picture-<id>`, apart from the note files. Versions of Kairo before this
  must be shown by test to ignore it.
- Only one copy is wanted in the group. A computer holding a picture some note uses uploads it
  when no computer lists it; if two list it, the one with the larger id removes its own. So a
  computer leaving the group doesn't take pictures with it.
- A computer downloads only pictures its notes refer to, so one it has just removed doesn't come
  straight back. A computer removing a picture removes its file too.
- Room on the relay is counted from the pictures listed there; the oldest added go up first.
- Notes and everything else go first. A picture that fails to upload or download is tried again
  next round and stops nothing else.
- On the relay, pictures may use 35 MB of the group's 50 MB, about 70 at the largest size
  **(my call; lower than the "roughly 100" first said, so text and tracked time keep room)**. Past
  it, a picture stays on its computer, and its note says "On this computer only: the relay's room
  for pictures is full." A synced folder has no such limit.
- A computer on an older Kairo shows the `![…](picture:…)` line as text and leaves it alone.

## Style

A **Style** choice in the note's bar, beside **Paper**, in both windows, per note:

- **Font:** Mono (today's, and the default), Sans (Instrument Sans), Serif (Fraunces).
- **Text size:** Small, Medium (default), Large.
- **Paper colour:** Usual (default), Cream, Sage, Sky, Rose. Each readable at WCAG 2.2 AA in
  both themes, links, faint marks and highlight included **(my call on the names)**.

The papers (lined, blank, dotted, grid) stay. Ruling is drawn with each line of text, so it stays
under the words beside larger headings and pictures.

Stored as columns on `notebook` and carried in the note's file. A file without them, as an older
Kairo writes, leaves this computer's choices as they were.

## Constraints

No dependency beyond the packages above (shrinking is done by the page; no image crate). No new
thread. Nothing running or loaded while Ledger and the pop-out are closed. Private: nothing new
leaves the computer except through the existing sync.

## Order

Three steps, each working and releasable on its own **(my call)**: the editor, then pictures,
then style. Release when the owner says.

## What to test

- Vitest: what is drawn and hidden by cursor position; the text unchanged on open; ticking by
  click and key; list keys; the cap; an outside change (cursor kept, not undone); picture type
  checks and the choice to redraw; preview text; style controls.
- Rust: title skipping picture lines; storing once; removal after 30 days only when unused; sync
  (arrives, one copy, uploader leaves, note before picture, full relay, notes still go when a
  picture fails, old file keeps style); backup and restore, old backups included.
- Measure: built size, and memory with Ledger and the pop-out open, before and after.
- `docs/device-checklist.md`: typing with an input method, a screen reader, paste, drop and the
  chooser on each system, both themes with every paper colour, narrow window, two computers.

## Left to the builder

How decorations are organised and updated (keep a keystroke under 16 ms at the cap), command and
file layout, exact sizes and colours within DESIGN.md.
