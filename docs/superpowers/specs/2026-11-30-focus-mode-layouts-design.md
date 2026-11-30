# A focus mode sets up its windows

A short design, approved in conversation up to the approach and the layout choice. The owner had no
need of their own in mind and took the suggested feature; calls made after that are marked below.

## Intent

Running a mode should leave the desk ready: session on, list blocked, apps open and each window in
its place. Today the pieces don't meet:

- The layout goes back as the session starts (`focus::insert` → `snap::on_focus_start`), before the
  mode opens its apps (`palette/mod.rs`, `Action::RunMode`), so an app that was closed isn't placed.
- A mode run on a task labels the session with the task's title, so a layout whose focus label is
  the mode's name isn't applied.

(Both found by reading the code; neither has been reproduced on a machine.)

## What it does

- Each mode has a **Window layout** choice in its settings row, next to its block list, listing the
  saved layouts and an empty choice.
- A mode's layout is the one chosen; with none chosen, the one whose focus label is the mode's name,
  so setups that work by label keep working. With neither, the mode behaves as it does today.
- Running the mode, with or without a task, places windows already open at once. The rest are
  placed as they appear, each once, until all are placed or 30 seconds pass.
- A window opened by the mode counts after it has been there about a second, so a splash screen
  isn't taken for the app.

## Approaches

- **A. Watch for each window (picked).** Look at the open windows about twice a second and place
  each as it appears. Quick apps snap at once, slow ones are caught, and nothing is moved twice.
- **B. Restore again after set delays.** Least code, but misses apps slower than the last try and
  pulls back windows moved in between.
- Ruled out: each system's new-window events, three separate implementations for little gain.

## Calls made

- A mode run uses only the mode's layout. The label match in `on_focus_start` doesn't also run, so
  a task title that happens to be a layout's focus label can't move windows a second time.
- Every other way of starting a session, and `layout <name>` in the palette, stay as they are.
- A newer mode run or layout restore ends the watch still going. Ending the session doesn't.
- Only apps in the layout are placed. The watch doesn't care which app the mode opened or how, so
  an app in the layout that you open yourself within the 30 seconds is placed too.
- Matching is as `snap::matched` does it: same app, its saved title first, else the next unfilled
  place for that app. An app with two saved windows whose titles have changed may swap them.
- An app that moves its own window after it has been placed wins.
- Nothing is said when a window is left where it is. Where windows can't be moved (Wayland, a Mac
  without Accessibility) the session and apps start as now, and the settings row says layouts can't
  be applied there, using `platform::cant_move_windows`.
- Removing a layout clears it from the modes that chose it, as removing a block list does. Saving
  over a layout of the same name keeps the choice.
- The mode's row in the palette adds the layout to what it says ("50 min · blocks Social · opens
  Word · layout Study").

## Constraints

No new dependency. One short-lived thread only while a watch runs, and nothing when idle. Windows,
macOS and Linux; Linux is checked only by CI. Modes and layouts stay on the computer they were made
on, so nothing changes in sync.

## Not in this

Starting apps a layout names but the mode doesn't. Saving a layout from the mode's row. Waiting
longer than 30 seconds, or a setting for it.

## Where, and what to test

`focus_modes.rs` and `db.rs` (a `layout` column, added the way other new columns are; backups from
before it restore with none), `snap.rs` (the watch), `focus.rs` (a start that skips the label
match), `commands.rs`, `src/api.ts`, `src/focus-modes.ts`, `docs/device-checklist.md`.

Unit tests for the choice of layout (chosen, by label, neither, removed) and for the watch's
decisions as a pure function: place once, wait out a new window, stop when done or timed out.
Real windows can only be checked by hand, through new checklist steps. Per the standing rule, no
focus session is started in a test copy on the owner's computer.
