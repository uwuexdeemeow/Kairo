# Focus Mode Layouts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Running a focus mode places its apps' windows by the mode's layout, including windows that appear after the run, with or without a task.

**Architecture:** A mode gains an optional layout name, resolved by one pure function (chosen, else focus label equal to the mode's name). A mode run with a layout starts its session without the label-based restore, opens the apps, then a short-lived thread in `snap.rs` places each window once as it appears, driven by a pure `Watch` state machine.

**Tech Stack:** Rust (Tauri 2, rusqlite), TypeScript with Vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-focus-mode-layouts-design.md`

## Global Constraints

- No new dependency. One short-lived thread only while a watch runs, nothing when idle.
- Windows, macOS and Linux; Linux is checked only by CI.
- Look about every 500 ms; a window the run opened counts after about 1 s; stop after 30 s.
- Modes and layouts stay on this computer; nothing changes in sync.
- UI text is plain, short, everyday English.
- **No test may move real windows or start a focus session in a running copy of Kairo.** Unit tests never call `snap::restore`, `snap::watch` or `snap::on_focus_start` with a layout whose label matches.
- Run `cargo test` from PowerShell in `src-tauri` (Git Bash's `link` breaks MSVC).
- Work on `main`; no version bump, tag or push in this plan.

## Review Focus

1. A splash window that closes before it settles: never placed, and the real window still is (Task 2).
2. A window already open when the mode runs: placed at the first look, no 1 s wait (Task 2).
3. A window the user drags after it was placed: never moved again, though still open (Task 2).
4. A mode whose chosen layout was removed: falls back to the label match, or none, without error (Task 1).
5. A second run while the first is still watching: the first stops (Task 2).

---

### Task 1: A mode keeps and resolves a layout

**Files:**
- Modify: `src-tauri/src/db.rs` (added-columns list, ~line 285)
- Modify: `src-tauri/src/focus_modes.rs`
- Modify: `src-tauri/src/snap.rs` (`remove`)
- Modify: `src-tauri/src/commands.rs` (`save_focus_mode`)
- Modify: `src-tauri/src/palette/commands.rs` (`mode_rows`, test `with_modes`)

**Interfaces:**
- Produces: `FocusMode.layout: Option<String>` (serialised `layout`)
- Produces: `focus_modes::save(conn, old, name, minutes, list_name: Option<&str>, layout_name: Option<&str>, apps)`
- Produces: `focus_modes::layout_for<'a>(mode: &FocusMode, layouts: &'a [snap::Layout]) -> Option<&'a snap::Layout>`
- Produces: `FocusMode::says(&self, layout: Option<&str>) -> String`
- Produces: Tauri command `save_focus_mode` takes `layout: Option<String>` after `list`

- [ ] **Step 1: Write the failing tests** in `focus_modes.rs`

Update existing `save(...)` calls with the new `None` argument, the `mode` closure with `layout: None`, and `says()` calls to `says(None)`. Add:

```rust
fn layout(c: &Connection, name: &str, label: Option<&str>) {
    let w = crate::snap::Placed { app: "word".into(), title: "a".into(), rect: crate::platform::Rect { x: 0, y: 0, w: 10, h: 10 } };
    crate::snap::save(c, name, vec![w]).unwrap().unwrap();
    crate::snap::set_focus_label(c, name, label).unwrap();
}

fn chosen(c: &Connection, mode: &str) -> Option<String> {
    let m = find(c, mode).unwrap().unwrap();
    layout_for(&m, &crate::snap::list(c).unwrap()).map(|l| l.name.clone())
}

#[test]
fn its_layout_is_the_one_chosen_else_the_one_labelled_with_its_name() {
    let c = conn();
    layout(&c, "Desk", None);
    layout(&c, "Books", Some("study"));
    save(&c, None, "Study", 50, None, Some("desk"), vec![]).unwrap().unwrap();
    assert_eq!(find(&c, "study").unwrap().unwrap().layout.as_deref(), Some("Desk"));
    assert_eq!(chosen(&c, "Study").as_deref(), Some("Desk"));
    // None chosen, or one that isn't there: by label.
    save(&c, Some("Study"), "Study", 50, None, Some("Gone"), vec![]).unwrap().unwrap();
    assert_eq!(find(&c, "study").unwrap().unwrap().layout, None);
    assert_eq!(chosen(&c, "Study").as_deref(), Some("Books"));
    // Neither.
    save(&c, None, "Write", 25, None, None, vec![]).unwrap().unwrap();
    assert_eq!(chosen(&c, "Write"), None);
}

#[test]
fn removing_a_layout_clears_it_and_saving_over_one_keeps_the_choice() {
    let c = conn();
    layout(&c, "Desk", None);
    save(&c, None, "Study", 50, None, Some("Desk"), vec![]).unwrap().unwrap();
    layout(&c, "desk", None);
    assert_eq!(chosen(&c, "Study").as_deref(), Some("Desk"));
    crate::snap::remove(&c, "DESK").unwrap();
    assert_eq!(find(&c, "study").unwrap().unwrap().layout, None);
    assert_eq!(chosen(&c, "Study"), None);
}
```

In `it_says_what_running_it_does` add:

```rust
assert_eq!(mode(Some("Social"), &["Word"]).says(Some("Study")), "50 min · blocks Social · opens Word · layout Study");
```

- [ ] **Step 2: Run** `cargo test focus_modes` — Expected: compile errors for `layout`, `layout_for`.

- [ ] **Step 3: Implement**
  - `db.rs`: add `("focus_modes", "layout", "TEXT")` with a one-line comment.
  - `focus_modes.rs`: field, `list`/`save` read and write it; `save` keeps the layout's own spelling and stores None for one that isn't there (as for `list`). `layout_for`: chosen name (case ignored), else the layout whose `focus_label` equals `mode.name`, case ignored. `says` appends `layout {name}` last. Update the module doc comment.
  - `snap::remove`: also `UPDATE focus_modes SET layout = NULL WHERE layout = ?1 COLLATE NOCASE`.
  - `commands.rs`: pass `layout.as_deref()`.
  - `palette/commands.rs` `mode_rows`: compute `layout_for(mode, &ctx.layouts)` and pass its name to both `says` calls; add `layout: None` in `with_modes`.

- [ ] **Step 4: Run** `cargo test` — Expected: all pass.

- [ ] **Step 5: Commit** — `A focus mode can keep a window layout, or take the one labelled with its name`

---

### Task 2: The run places windows as they appear

**Files:**
- Modify: `src-tauri/src/snap.rs`
- Modify: `src-tauri/src/focus.rs`
- Modify: `src-tauri/src/focus_modes.rs` (`start`)
- Modify: `src-tauri/src/palette/mod.rs` (`Action::RunMode`)

**Interfaces:**
- Consumes: `focus_modes::layout_for`
- Produces, in `snap.rs`:
  - `pub struct Watch`; `Watch::new(windows: Vec<Placed>, already_open: Vec<String>) -> Watch`
  - `Watch::step(&mut self, at: Duration, open: &[(String, String, String)]) -> Vec<(String, Rect)>` (`open` is id, app, title; `at` is time since the watch began)
  - `Watch::done(&self, at: Duration) -> bool`
  - `pub fn open_now() -> Vec<(String, String, String)>` (the listing `restore` builds today; `restore` uses it)
  - `pub fn claim() -> u64`, `pub fn is_current(run: u64) -> bool` (a static `AtomicU64`)
  - `pub fn watch(layout: &Layout, already_open: Vec<String>, run: u64)` (blocking)
- Produces: `focus::start_leaving_windows(conn, minutes, label: Option<&str>, task: Option<&str>, now) -> Result<Active>`
- Produces: `focus_modes::start(...) -> Result<(Vec<ModeApp>, Option<snap::Layout>)>`

- [ ] **Step 1: Write the failing tests** in `snap.rs`

```rust
fn ms(n: u64) -> Duration { Duration::from_millis(n) }
fn win(id: &str, app: &str, title: &str) -> (String, String, String) { (id.into(), app.into(), title.into()) }
fn placed(app: &str, title: &str, x: i32) -> Placed { Placed { app: app.into(), title: title.into(), rect: Rect { x, y: 0, w: 10, h: 10 } } }
fn ids(moves: &[(String, Rect)]) -> Vec<&str> { moves.iter().map(|m| m.0.as_str()).collect() }

#[test]
fn a_watch_places_open_windows_at_once_and_new_ones_after_they_settle() {
    let mut w = Watch::new(vec![placed("word", "a", 1), placed("chrome", "b", 2)], vec!["1".into()]);
    assert_eq!(ids(&w.step(ms(0), &[win("1", "word", "a")])), ["1"]);
    let both = [win("1", "word", "a"), win("2", "chrome", "b")];
    assert!(w.step(ms(500), &both).is_empty());
    assert!(w.step(ms(1000), &both).is_empty());
    assert!(!w.done(ms(1000)));
    // Seen first at 500 ms, so settled at 1500. The window already placed isn't moved again.
    assert_eq!(ids(&w.step(ms(1500), &both)), ["2"]);
    assert!(w.done(ms(1500)));
}

#[test]
fn a_watch_passes_over_a_splash_that_closes_before_it_settles() {
    let mut w = Watch::new(vec![placed("word", "a", 1)], vec![]);
    assert!(w.step(ms(0), &[win("splash", "word", "")]).is_empty());
    assert!(w.step(ms(500), &[win("splash", "word", "")]).is_empty());
    assert!(w.step(ms(1000), &[win("real", "word", "a")]).is_empty());
    assert_eq!(ids(&w.step(ms(2000), &[win("real", "word", "a")])), ["real"]);
}

#[test]
fn a_watch_moves_each_window_once_and_gives_up_after_thirty_seconds() {
    let mut w = Watch::new(vec![placed("word", "a", 1), placed("word", "b", 2)], vec!["1".into()]);
    let one = [win("1", "word", "a")];
    assert_eq!(ids(&w.step(ms(0), &one)), ["1"]);
    assert!(w.step(ms(500), &one).is_empty());
    assert!(!w.done(ms(29_999)));
    assert!(w.done(ms(30_000)));
}

#[test]
fn a_newer_run_ends_the_one_before() {
    let first = claim();
    assert!(is_current(first));
    let second = claim();
    assert!(!is_current(first) && is_current(second));
}
```

And in `focus_modes.rs`, update the two existing `start(...)` uses and add (the layout's label is the task's title, so a wrong restore would be the one this rules out):

```rust
#[test]
fn running_one_hands_back_its_layout_even_on_a_task() {
    let c = conn();
    layout(&c, "Desk", None);
    save(&c, None, "Study", 50, None, Some("Desk"), vec![]).unwrap().unwrap();
    let task = crate::tasks::add(&c, "Essay", 1).unwrap().unwrap();
    let (_, found) = start(&c, &find(&c, "study").unwrap().unwrap(), Some(&task.id), 1_000).unwrap();
    assert_eq!(found.map(|l| l.name).as_deref(), Some("Desk"));
}
```

- [ ] **Step 2: Run** `cargo test snap` — Expected: compile errors for `Watch`, `claim`.

- [ ] **Step 3: Implement**
  - Constants in `snap.rs`: `WATCH_EVERY` 500 ms, `SETTLE` 1000 ms, `WATCH_FOR` 30 s.
  - `step`: forget first-seen times of ids no longer open; a window is eligible if it was in `already_open` or has been seen for `SETTLE`, and was never returned before. Run `matched` on the places still pending against the eligible windows, remove the filled places, remember the ids.
  - `done`: nothing pending, or `at >= WATCH_FOR`.
  - `watch`: return if `platform::cant_move_windows()` is some. Loop while `is_current(run)`: step with `open_now()`, `place_window` each move (a refusal is ignored), break when done, sleep `WATCH_EVERY`.
  - `restore` calls `claim()` first, so `layout <name>` and label restores end a watch.
  - `focus.rs`: let the insert and by-hand start take whether to call `snap::on_focus_start`; `start_leaving_windows` ends the running session like `start_by_hand` and skips it. `start_by_hand` and `pomodoro` behave as before.
  - `focus_modes::start`: resolve `layout_for(mode, &snap::list(conn)?)`; with one use `start_leaving_windows`, else `start_by_hand`; return it cloned beside the apps.
  - `RunMode` in `palette/mod.rs`: `let run = snap::claim();` (always); with a layout take `already_open` ids from `open_now()` **before** launching; launch the apps; then `after_hiding(move || snap::watch(&layout, already, run))`.

- [ ] **Step 4: Run** `cargo test` — Expected: all pass, no new warnings.

- [ ] **Step 5: Commit** — `Running a focus mode puts its windows in place as they appear`

---

### Task 3: The Window layout choice, and the checklist

**Files:**
- Modify: `src/api.ts`, `src/focus-modes.ts`, `src/main.ts` (~lines 1740, 2085, and the `setUpModeForm` call)
- Modify: `index.html` (the Modes paragraph), `src/styles.css` only if the row needs it
- Modify: `src-tauri/src/commands.rs`, `src-tauri/src/lib.rs`
- Modify: `docs/device-checklist.md` (Focus modes section)
- Test: `src/focus-modes.test.ts`

**Interfaces:**
- Consumes: command `save_focus_mode` with `layout`
- Produces: command `cant_move_windows() -> Option<String>`; `api.cantMoveWindows()`
- Produces: `FocusMode.layout: string | null`; `api.saveFocusMode(old, name, minutes, list, layout, apps)`
- Produces: `interface ModeLayouts { saved: WindowLayout[]; cant: string | null }` in `focus-modes.ts`; `renderModes(modes, lists, layouts: ModeLayouts)`; `setUpModeForm(lists: () => string[], layouts: () => ModeLayouts)`

- [ ] **Step 1: Write the failing tests**

Update the existing calls and expected arguments (`study` gets `layout: null`; pass `none = { saved: [], cant: null }`). Add:

```ts
const desk = { name: "Desk", windows: [], focusLabel: null };
const books = { name: "Books", windows: [], focusLabel: "study" };

it("offers the saved layouts, and says which one the name picks", () => {
  renderModes([study], [], { saved: [desk, books], cant: null });
  const pick = $<HTMLSelectElement>(".mode-layout");
  expect(pick.getAttribute("aria-label")).toBe("Window layout");
  expect(pick.value).toBe("");
  expect([...pick.options].map((o) => o.textContent)).toEqual(["Your “Books” layout, by its focus label", "Your “Desk” layout", "Your “Books” layout"]);
  renderModes([{ ...study, name: "Write" }], [], { saved: [desk], cant: null });
  expect($<HTMLSelectElement>(".mode-layout").options[0].textContent).toBe("No window layout");
});

it("saves the layout chosen", async () => {
  api.saveFocusMode.mockResolvedValue([study]);
  renderModes([study], ["Social"], { saved: [desk], cant: null });
  const pick = $<HTMLSelectElement>(".mode-layout");
  pick.value = "Desk";
  pick.dispatchEvent(new Event("change"));
  expect(api.saveFocusMode).toHaveBeenLastCalledWith("Study", "Study", 50, "Social", "Desk", [word]);
  await settle();
});

it("says why layouts can't be applied here", () => {
  renderModes([study], [], { saved: [desk], cant: "Wayland doesn't let apps move other apps' windows." });
  expect($(".mode-layout-cant").textContent).toContain("Wayland");
});
```

- [ ] **Step 2: Run** `npm test -- focus-modes` — Expected: the new tests fail.

- [ ] **Step 3: Implement**
  - The select sits after the block list, class `mode-layout`. When `cant` is set, a `p.muted.mode-layout-cant` under the row shows it.
  - `main.ts`: keep `modeLayouts` beside `savedLists`, filled from `api.layouts()` and `api.cantMoveWindows()` when the Focus view loads; both `renderModes` calls and `setUpModeForm` use it.
  - `commands.rs`/`lib.rs`: `cant_move_windows` returns `platform::cant_move_windows().map(str::to_string)`.
  - `index.html`: the Modes paragraph ends "…blocks the list you choose, opens the apps you pick and puts their windows where your layout says. Modes stay on this computer."
  - Checklist, Focus modes, new steps: save a layout with two of the mode's apps, close them, run the mode (*expect* each window in its place as it opens, within 30 s); repeat with the apps open (*expect* they move at once); run on a task (*expect* the same); drag a placed window during the wait (*expect* it stays); a slow app past 30 s stays where it opens; on Wayland the row says why and the session still starts.

- [ ] **Step 4: Run** `npm test`, `npm run build`, then `cargo test` in PowerShell — Expected: all pass.

- [ ] **Step 5: Commit** — `Chrono's Modes choose a window layout`
