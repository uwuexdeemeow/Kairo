# Checking Kairo on real machines

Kairo's tests and CI builds prove the code compiles and its logic holds on Windows, macOS and
Linux, but how each system grants permissions, delivers keys and moves files only shows on a real
machine. This is what to try on each, with what should happen. Windows was gone through on
27 Oct 2026 (1.9.0): sites from Brave's address bar, the full-screen shortcut block and its
setting, the tray's Command palette, CSV export, backup and restore, and combining two copies
through a folder all worked, after three fixes (borderless maximized full-screen windows, folder
switching, sub-second CSV rows).

If something goes wrong, run Kairo from a terminal so its messages show, and copy what it prints:

- **Mac:** `/Applications/Kairo.app/Contents/MacOS/Kairo`
- **Linux:** `kairo` (from the `.deb`) or the `.AppImage` file itself
- **Windows:** messages aren't shown in release builds; describe what you saw instead.

Kairo goes idle after 2 minutes without input (30 in games and video), so keep using the machine
while checking tracking.

## Tray and dashboard

On Windows and a Mac:

1. **Click.** Left-click the tray icon (menu bar icon on a Mac), then try a double-click.
   *Expect:* the dashboard opens either way, once, never two windows. Right-click (or, on a Mac,
   any other click) shows the menu.
2. **Menu.** *Expect:* Open dashboard, Check for updates, Command palette (with its
   shortcut), Pause tracking and Quit Kairo, in that order. Open dashboard opens the dashboard, and
   if it's already open, brings it forward. Check for updates shows a notification saying Kairo is
   up to date, or that it's installing the newer version.
3. **Settings.** On the dashboard's Home, press Chrono's Settings while Chrono is closed.
   *Expect:* Chrono opens on its Settings page, which starts with a line pointing to Kairo's
   settings; its link opens the dashboard's Settings tab. Change the theme there with Chrono open.
   *Expect:* Chrono repaints without a restart.

On Linux the tray doesn't report clicks, so open the menu instead: *expect* the same five items,
and Open dashboard and Check for updates work as above.

## Mac

1. **Install.** Open the `.dmg`, copy Kairo to Applications, run `xattr -cr /Applications/Kairo.app`
   once, open it. *Expect:* a Screen Recording request (for window titles). Allow it, then quit and
   reopen Kairo when macOS asks.
2. **Tracking.** Use a couple of apps for a few minutes. *Expect:* they show on Today with their
   names and icons, and window titles in Recent sessions.
3. **Sites in Safari or Chrome** (no extension). Visit a site for a minute. *Expect:* macOS asks
   once whether Kairo may control the browser; after allowing, the site shows under Sites.
4. **Sites in Firefox or Opera** (no extension). Visit a site for a minute. *Expect:* one
   Accessibility request (System Settings → Privacy & Security → Accessibility); after allowing,
   the site shows under Sites. If it never does, run Kairo from the terminal and note what it says.
5. **Palette.** Press Option+Space. *Expect:* the palette opens; Esc closes it.
6. **Full screen.** Put an app in full screen (the green button) and press Option+Space.
   *Expect:* nothing. Turn on Kairo's settings → Command palette → "Open it over games and full-screen
   apps too" and press it again. *Expect:* it opens. The menu bar's Kairo menu → Command palette
   opens it either way.
7. **Controller.** Connect a gamepad, open a non-game app, and for 3 minutes touch only the
   controller (move a stick fully, press buttons). *Expect:* the sidebar never says Idle, and macOS
   doesn't ask for Input Monitoring. A controller left alone should still let Kairo go idle.

## Linux, GNOME on Wayland (Ubuntu's default)

1. **Install** the `.deb` (or run the AppImage). *Expect:* a notification asking to log out and
   back in. Do so.
2. **Extension on.** `gnome-extensions list --enabled | grep kairo` *Expect:*
   `kairo@uwuexdeemeow.github.io`.
3. **Tracking.** Use Firefox, Files and the Terminal (native Wayland apps) for a few minutes.
   *Expect:* each shows on Today with its icon.
4. **Idle.** Leave the machine alone for 3 minutes. *Expect:* the sidebar says Idle.
5. **Palette.** Press Ctrl+Space. *Expect:* the palette opens. Settings → Keyboard → View and
   Customise Shortcuts → Custom Shortcuts lists "Kairo command palette". Change the shortcut in Kairo's settings; *expect* the
   GNOME shortcut to follow.
6. **Full screen.** Press F11 in Firefox, then Ctrl+Space. *Expect:* nothing, unless the
   full-screen setting is on.
7. **Focus blocking.** Mark an app distracting in Categories, start a 25-minute focus session and
   switch to it. *Expect:* it minimizes and Kairo's blocked window shows.
8. **Game (Steam, Proton or native).** Play for a minute. *Expect:* it shows under the game's
   name, filed as distracting, as on Windows.
9. **Controller.** As on the Mac, step 7.
10. **Update.** When a newer version is out, use Check for updates in Kairo's settings. *Expect:* the
    `.deb` asks for your password, then Kairo restarts on the new version.

## Linux, KDE Plasma on Wayland

1. **Install** and open Kairo; no logout needed.
2. **Tracking.** Use Dolphin, Konsole and a browser. *Expect:* each shows on Today.
3. **Idle.** Leave it alone 3 minutes. *Expect:* Idle. (If Kairo never goes idle on Plasma, say
   so: its idle time comes from Plasma's screen locker, whose units weren't certain.)
4. **Palette.** Press Ctrl+Space. *Expect:* it opens; System Settings → Shortcuts lists Kairo's
   "Open the command palette".
5. **Focus blocking**, as on GNOME, step 7.

## Linux: the gaps the code read found (X11, a stock tray, other Wayland desktops)

Nothing here has run on a real machine; each step is a guess the code makes.

1. **X11 session.** Log in to "Ubuntu on Xorg" (or any X11 session). *Expect:* tracking, idle and the
   palette shortcut all work without any extension or manual shortcut, and the palette is
   transparent over the desktop (it is "tinted", not frosted). Without a compositor, say whether it
   draws on a solid box.
2. **Stock GNOME tray.** On GNOME without the AppIndicator extension, open Kairo's Settings.
   *Expect:* under the palette shortcut, a line about the AppIndicator extension and
   `kairo --dashboard`. Run `kairo --dashboard` from a terminal. *Expect:* the dashboard opens.
3. **Palette focus on Wayland.** Press the shortcut with another app in front. *Expect:* the palette
   opens and typing goes into it at once. If the keys go to the app behind, say so: Wayland may
   ignore the focus request.
4. **Another Wayland desktop** (Sway, Hyprland). *Expect:* a native app isn't tracked, only
   XWayland ones; idle never shows; Settings lists both, and says to add a shortcut running
   `kairo --palette` (and `kairo --ring`).
5. **A shortcut that's taken.** On X11, give another program Ctrl+Space and start Kairo. *Expect:*
   Settings says another program is holding the palette's keys.
6. **Clipboard tools.** Without `wl-clipboard` and `xclip` installed, Settings says to install one.
   With one installed, copy a password from a manager. *Expect:* it isn't in the palette's `clip`.
7. **Reminder buttons.** When a reminder shows, click its action. *Expect:* it works, or say it
   doesn't: notification actions on Linux are assumed unsupported.

## Palette: files and settings

On Windows, a Mac and Linux. Open the palette with Ctrl+Space (Option+Space on a Mac). Below,
"Ctrl+Enter" means ⌘+Enter on a Mac.

1. **Find a file.** Type part of a file's name from your Documents folder (at least 2 letters).
   *Expect:* the file shows under Files, after the other results, within a second. Up to 5 files
   show.
2. **Open and show.** Press Enter on a file row. *Expect:* the file opens. Search again and press
   Ctrl+Enter. *Expect:* its folder opens (Explorer, Finder or your file manager) with the file
   selected, and the footer said "Show in folder" while the row was selected.
3. **Flip a switch.** Type "login" and press Enter. *Expect:* the row under Settings shows On or
   Off and flips, and the palette stays open. It's titled "Start with Windows", "Open at login"
   (Mac) or "Start at login" (Linux). Open the dashboard's Settings. *Expect:* its switch matches.
4. **Jump to a setting.** Type "evening" and press Ctrl+Enter. *Expect:* Chrono opens on its
   Settings page, scrolled to Evening summary, focused and highlighted for about a second and a
   half. Do the same with "theme". *Expect:* the dashboard opens on Theme the same way (Theme
   isn't a switch, so Enter jumps there too).
5. **Flip a switch with its page open.** Open Chrono's Settings page, then the palette, type
   "nudges" and press Enter. *Expect:* the Focus nudges row flips between On and Off, and the
   switch on the open Settings page changes to match without reopening it.
6. **Strict mode holds.** In Chrono, turn on Strict blocking and start a focus session. In the
   palette, type "focus blocking" and press Enter. *Expect:* the row keeps its On or Off, its
   second line says "Strict mode is on, so these stay as they are until the focus session ends.",
   and it stays selected. End the session afterwards.
7. **Turn file search off.** In the dashboard's Settings → Command palette, turn off "Search
   files", then type the same file name. *Expect:* no Files section.

**Windows only:** from a terminal, run `kairo.exe --search-files <word>`. *Expect:* it prints what
file search finds, a quick way to check Windows Search by itself.

**Linux only:**

- On a system without localsearch (tracker) or plocate/locate, type 2 or more letters. *Expect:*
  one row, "File search needs localsearch or plocate".
- On a system with plocate. *Expect:* results come only from the home folder.
- On a system with plocate, type a short query that matches many system files, like "conf" or
  "lib", with a file in your home folder named so too. *Expect:* that home file still shows.

## Ledger

On Windows, a Mac and Linux.

1. **Open.** From Ledger on the dashboard's Home, the tray's Open Ledger, and the palette's `ledger`.
   *Expect:* the same Ledger window each time, never two, with tasks you had on Chrono's Focus
   page already in it (as Medium, with no day).
2. **Quick add.** Type `essay draft !h fri`. *Expect:* "High · Fri …" under the field as you type;
   Enter adds "essay draft" under Upcoming with a red dot and the day. Add `call "tue"`.
   *Expect:* a task called "call tue" under No date.
3. **Groups.** Give one task today's date and another yesterday's (click its title for the panel).
   *Expect:* Overdue (red) at the top, then Today, Upcoming and No date; within each, High first.
   A task's Low button takes its dot away.
4. **Start focus.** Press Start focus on a task. *Expect:* a session for the length last picked on
   Chrono's timer; the row says "Focusing now", and Chrono's Focus page says "Focusing on “…”".
5. **Done.** Tick a task. *Expect:* it folds under "Done (1)"; unticking brings it back.
6. **Due reminder.** In Ledger's Settings, set the morning time a couple of minutes ahead, with a
   task due today. Keep using the computer. *Expect:* within a minute of that time, "Due today:
   …" as a notification, once. On a Mac the first one may ask to allow notifications.
7. **Exact reminder.** Give a task a reminder two minutes ahead. *Expect:* "Reminder: …" at that
   time. Set one, then leave the computer alone past it for 3 minutes. *Expect:* nothing until you
   come back, then the reminder.
8. **Chrono.** On Chrono's Focus page, the Tasks block. *Expect:* a pick of the open tasks in
   Ledger's order with Start focus, and Open Ledger, which opens it.
9. **Palette.** Type `task buy milk !l tmr`. *Expect:* the row says "Low · <tomorrow> · In Ledger";
   Enter adds it to Ledger. Type `tasks`. *Expect:* your open tasks with their due days.
   `focus 25 ess` still says "For your task “essay draft”".
10. **Two computers.** With two combined computers (one on 1.27 or later), give a task a day and
    High on one. *Expect:* within about 5 minutes the other shows the same; a reminder sent on one
    isn't sent again on the other.

## New look

On Windows and a Mac, in light and dark (Kairo's settings → Appearance).

1. **Dashboard.** *Expect:* a greeting for the hour ("Good morning, *let's begin.*" until noon), the
   date in small capitals, and Chrono's dial, Ledger's notebook and the palette's key in a row,
   lined up. The dial's ring shows today's productive (blue), other and distracting (orange) time,
   with today's total in its middle. Hovering lifts each; clicking opens its app.
2. **Paper.** *Expect:* dark is deep blue ink, light is cream paper, both with a faint grain; text
   in Instrument Sans, titles and big numbers in Fraunces. Each window's buttons and links in its
   app's colour: Chrono blue, Ledger amber, the palette violet.
3. **Chrono.** Today: a small dial beside the big number. Focus: a watch whose ring unwinds as a
   session runs; let a short session end with the Focus page open. *Expect:* one pulse.
4. **Ledger.** Tick a task. *Expect:* an ink stroke drawn through it, then it moves to Done. An
   overdue task has a red ribbon in the margin; a pinned note a gold one. Rows line up whatever
   they show (day, bell, note, time).
5. **Palette.** On Windows press Alt+Space. *Expect:* the new paper, the search field like a
   raised key, small-capital section labels, the selected row lit violet. The same on a Mac.
6. **Blocked window.** Start a focus session and open a blocked app. *Expect:* a watch with the
   minutes left over "<app> is blocked".
7. **Reduced motion.** Turn on the system's reduce-motion setting. *Expect:* no settling, lifting,
   ink stroke or pulse; everything still works.

## One window

On Windows and a Mac.

1. **Switching.** Open the dashboard, then Chrono from its dial. *Expect:* the same window shows
   Chrono (no second window), titled "Chrono"; ← Kairo at the top of its sidebar goes back to the
   dashboard. The same with Ledger.
2. **From elsewhere.** With the dashboard open, open Ledger from the palette, then Chrono from the
   ring, then a reminder's task. *Expect:* always the one window, on the right screen.
3. **Size.** Resize the window on Ledger, go back to the dashboard and to Chrono, quit and reopen.
   *Expect:* the same size and place throughout.
4. **Typing kept.** Start typing a note, press ← Kairo within a second, come back. *Expect:* the
   note has what you typed.
5. **Tasks.** *Expect:* cards with chips (due day, 🔔 time, 📝, focus time); ▶ shows under the
   pointer and starts focus; Rename shows on hover; the panel slides over the list and its × or
   Esc closes it. Make the window narrow. *Expect:* chips shrink, then move under the title;
   nothing overlaps or cuts a title to nothing.
6. **Notes.** *Expect:* cards with a preview; the open note on a sheet with B, I and ☐ (each acts on
   the text), Pin, Delete, and "Saving…" then "Saved" underneath. Narrow the window. *Expect:*
   the list, then the note with ← Notes.
7. **Add a task.** Type something without pressing Enter and wait 20 seconds. *Expect:* it's still
   there.

## Ring

On Windows and a Mac (⌥ for Alt).

1. **Hold and turn.** Hold Alt, press Q. *Expect:* a small ring at the pointer, the last segment
   picked lit at the top (Chrono the first time) with its logo, name and line ("2h 05m today").
   Still holding Alt, press Q twice. *Expect:* it turns to the next two. Let go of Alt. *Expect:*
   that app opens and the ring goes.
2. **Back.** Hold Alt, press Q, then Shift+Q. *Expect:* it turns back one.
3. **Tap.** Press Alt+Q and let go at once. *Expect:* the ring stays. ← → and the scroll wheel turn
   it; Enter opens; 1–7 open a segment; Esc, or clicking elsewhere, closes it.
4. **Drag.** Open it with a tap, press on the ring and drag round. *Expect:* it follows and snaps;
   letting go leaves it there. Click the lit one, or press Enter. *Expect:* it opens. A plain
   click on a side segment opens that one.
5. **Edges.** Open it with the pointer in each corner of the screen, and on a second screen.
   *Expect:* always wholly on the screen.
6. **Actions.** New task: Ledger with "Add a task" ready. New note: a new note. Focus 25: a
   25-minute session; with one running, it's dimmed and opening it says one is running.
7. **Elsewhere.** The tray's App ring and the palette's `ring` open it too. In Kairo's settings,
   change its shortcut; trying the palette's keys says they open the palette.
8. **Light and dark.** *Expect:* paper or deep blue ink, nothing around the ring but the screen.
9. **Games.** In a full-screen game, Alt+Q does nothing unless "Open over games and full-screen apps
   too" is on.

## Ring: arranged your way

On Windows, a Mac and Linux. Kairo's dashboard.

1. **On Home.** *Expect:* "App ring" among the apps, with its drawing and its shortcut as keys.
   Clicking it opens the ring.
2. **Arrange.** Settings → App ring → What's on it. Tick This week, All notes and Pause tracking;
   move All notes to the top with ↑. *Expect:* the preview redraws each time; the ring then opens
   with All notes first (if it was the last one used, on it) and the new ones drawn with their own
   marks: a sheet behind a sheet, a week's bars, two bars.
3. **Limits.** Untick until three are left. *Expect:* the last three can't be unticked, and the line
   says "At least three stay on the ring." The ring shows three segments, none twice. Tick until
   ten. *Expect:* the rest can't be ticked. Reset goes back to the first seven.
4. **New items.** Pause tracking: the tray's item says Resume tracking, and the ring's segment shows
   a triangle, "Resume tracking", "Paused". All notes opens the pop-out's list; This week opens
   Chrono's Week; Settings opens Kairo's settings.
5. **Focus length.** Set Focus to 45. *Expect:* the segment says "Focus 45" and starts 45 minutes
   (only in a copy that isn't your own, as with every focus check).
6. **App settings.** Settings → App settings. *Expect:* Chrono and Ledger with Open (Ledger's opens
   on its Settings view), Command palette and App ring with Show, which brings their section into
   view.

## Ledger notes

On Windows, a Mac and Linux. Open Ledger's Notes.

1. **New.** Press + New note and type `# Essay plan`, Enter, `- [ ] intro`, Enter. *Expect:* the
   heading large and in Ledger's ink, its `#` gone once the cursor leaves the line, and a second
   box started for you. Enter again on the empty item. *Expect:* the list ends. The note is titled "Essay plan" in the list.
2. **Writing.** Type `**bold**`, `*italic*`, `` `code` ``, `[site](https://example.com)`. *Expect:*
   each styled, their marks shown only on the cursor's line, the cursor always on the letter
   you're typing (also on long wrapped lines). Select a word and press Ctrl+B (⌘+B on a Mac). *Expect:* `**` around it; Ctrl+Z undoes it.
3. **Boxes.** Click a box. *Expect:* ticked, its words struck through; click again to untick.
4. **Saving.** Type, then close Ledger at once and reopen it. *Expect:* the text is all there.
5. **List.** Make two more notes, pin one. *Expect:* the pinned one on top with 📌, then the newest
   edited. Search for a word inside one note's text. *Expect:* only that note.
6. **Delete.** Delete a note. *Expect:* "Delete “…”? Tasks attached to it lose the link." with
   Delete and Keep; Keep leaves it, Delete removes it.
7. **Tasks.** On Tasks, open a task's panel: + Attach a note, pick "New note: <task>". *Expect:*
   Notes opens on a note headed with the task's name; the task's row shows 📝, and the note says
   "Attached to: <task> ↗", which goes back to the task.
8. **Palette.** `note buy milk` opens Ledger on a new note "buy milk". `notes` lists them; a word
   from inside a note's text offers it under Notes.
9. **Two computers.** With two combined computers, write a note on one. *Expect:* within about
   5 minutes (sooner, 30 seconds after typing stops) it's on the other. Edit the same note on both
   before either syncs. *Expect:* both end with the note and one "(conflicted copy)" of the edit
   that lost. Delete a note on one. *Expect:* it goes from the other too, and doesn't come back.

## A note popped out

On Windows, a Mac and Linux. No focus session involved. Open a note in Ledger's Notes.

1. **Pop out.** Press Pop out. *Expect:* a small window (about 400 × 540) titled with the note's
   title, its text in Ledger's editor, B / I / ☐ on the left, 📌 (pressed) and ↗ on the right,
   "Saved · N words" under it. It stays above other apps you click into.
2. **Both windows.** Type a line in the pop-out, then click into Ledger. *Expect:* the line is
   already there. Tick a box in Ledger, click back into the pop-out. *Expect:* ticked, the caret
   where it was. Rename the note's first line in either. *Expect:* the pop-out's title follows.
3. **Floating.** Press 📌. *Expect:* unpressed; other apps can cover the window. Close it and pop
   the note out again. *Expect:* still unpressed. Turn it back on.
4. **Another note.** Pop out a second note. *Expect:* the same window switches to it; no second one.
5. **Remembered.** Move and resize the window, close it, pop out again. *Expect:* where you left it.
6. **Apart from Kairo.** Close Kairo's window. *Expect:* the pop-out stays (on a Mac, Kairo stays in
   the Dock until it closes too). ↗ opens Ledger on the note.
7. **Deleted.** With a note popped out, delete it in Ledger. *Expect:* the pop-out goes to its list
   at once, the note not in it (don't leave Notes first). Undo in Ledger. *Expect:* it's back in
   the pop-out's list. With All notes popped out, delete a note in Ledger. *Expect:* gone from the
   pop-out's list at once; `notes` in the palette doesn't find it either.
8. **Deleting in the pop-out.** In a popped-out note, press the bin at the bar's right (in ⋯ when
   the window is narrow). *Expect:* the list, "Deleted “…” · Undo" floating above its foot, the
   note gone from Ledger's Notes too. Undo. *Expect:* the note again, all of it, in both. In the
   list, hover a note and press its bin, or arrow to it and press Delete. Close the pop-out, then
   look in Ledger. *Expect:* the deleted notes stay gone. Delete one, quit Kairo from the tray,
   start it again. *Expect:* still gone.
9. **All notes.** In Ledger's Notes, press Pop out beside + New note. *Expect:* the small window
   titled "Notes": a search box, + New, your notes as cards with two lines of each under its title (pinned ones with the ribbon). Pick one; ☰
   goes back to the list. + New starts an empty note, ready to type, its prompt faint.
10. **Without Ledger.** With Ledger closed, type `new note` in the palette, then `create note
   groceries`. *Expect:* each opens a new note in the small window (the second starting
   "groceries"); Ledger stays closed. The ring's New note does the same. In the palette, `notes`
   leads with "All notes in a small window"; on a note's row, Ctrl+Enter (⌘+Enter) pops it out.

## Ledger, safer and keyboard-first

On Windows, a Mac and Linux. No focus session involved.

1. **Undo.** Delete a task from its panel. *Expect:* it's gone, "Deleted “…” · Undo" floating at the
   window's foot (the list doesn't jump) with the keyboard on Undo; Ctrl+Z (⌘Z) brings it back. Delete two in a row: the first is deleted
   for good. Delete a note: no question, the same Undo line. Leaving the view
   makes a waiting delete final; the keyboard lands on the next task or the search, never nowhere.
2. **Panel.** Scroll down a long list and open a task. *Expect:* the panel opens beside it, the card
   lit, the keyboard in its title; Esc puts it back on the task.
3. **Keys.** Ctrl+1/2/3/4/5 switch views (Tasks, Calendar, Notes, Done, Settings); ↑/↓ move along the tabs; Ctrl+N focuses Add a task (in Notes,
   starts a note); / jumps to the add field or the notes' search.
4. **Priority.** Ordinary tasks have no mark, High a filled amber dot, Low a faint ring.
5. **A failing save** (hard to cause by hand; skip unless the database is busy): the footer turns
   orange, Copy text appears, and opening another note says why it's staying.

## Ledger: the sidebar counts and the Done log

On Windows, a Mac and Linux, in both themes. No focus session involved: don't press Start.

1. **The counts follow what you do.** Note the Notes count. Press Ctrl+N in Notes. *Expect:* the
   count goes up by one at once, not at the next refresh. Delete that note. *Expect:* it goes down
   at once, while the Undo line is still showing, and back up if you press Undo.
2. **The Tasks count ignores Find.** With 5 open tasks, type a word only one has in Find a task.
   *Expect:* the sidebar still says 5.
3. **Done.** Tick two tasks off, then open Done (Ctrl+4). *Expect:* both under Today, newest first,
   each with the time it was done; "This week 2 done" above (with the focus time when a session
   was run on them), and last week beside it.
4. **Reopen.** Press Reopen on one. *Expect:* it leaves Done and is open again at the bottom of its
   group in Tasks; the Tasks count goes up by one.
5. **Delete and Undo.** Press Delete on a done task. *Expect:* it goes, the Undo line shows at the
   foot, Undo brings it back; leaving Done makes the delete final.
6. **Find, Show older, empty.** Type part of a title in Find. *Expect:* only those; nonsense says
   "No done task matches." With old done tasks, Show older adds four weeks at a time. With none
   done at all: "Nothing done yet. Tick a task off and it lands here."
7. **Open a task from Done.** Click a title. *Expect:* Tasks opens with that task's panel.
8. **Narrow window.** At the smallest window size, Find drops under the week line, rows don't
   overflow, and on a touch screen Reopen and Delete are always visible.

## Ledger: steps in a task

On Windows, a Mac and Linux. No focus session involved.

1. **Add steps.** Open a task. Under Remind me, type a step in "Add a step" and press Enter.
   *Expect:* it joins the list, the keyboard stays in the field, the title says 1 step and the task's
   row shows "0/1".
2. **Tick.** Tick it. *Expect:* its line is struck through and quieter, the row says "1/1", and the
   task can still be ticked off with steps left open.
3. **Paste a list.** Copy three lines from a note (some starting `- `, `1.` or `- [ ]`) and paste
   them in the field. *Expect:* three steps, bullets gone. Pasting one line just pastes text.
4. **Edit, move, remove.** Change a step's text and press Tab. *Expect:* kept. Clear a step's text
   and leave it: it goes. Alt+↑/↓ in a step moves it and the keyboard goes with it. Backspace in an
   empty step removes it and lands on the step above.
5. **Thirty.** With 30 steps the field is greyed and says "Up to 30 steps".
6. **Two computers.** On two combined computers, add steps on one. *Expect:* the other shows them
   within a sync round, ticks included; deleting the task removes them.

## Ledger: repeating tasks

On Windows, a Mac and Linux. No focus session involved.

1. **Quick add.** Type `water plants every day` in Add a task. *Expect:* under the field, "Tue 3 Nov ·
   Every day" (today's date), and the task has a repeat arrow on its row. Try `report every fri !h`:
   "High · Fri 6 Nov · Every week". `every weekday` on a weekend starts on Monday.
2. **Set it in the panel.** Open a task with no due day, choose Repeat → Every week. *Expect:* it
   becomes due today and the row shows the arrow. Choose Never: the arrow goes, the day stays.
3. **Tick it.** Tick a task that repeats weekly and is due today. *Expect:* it goes to Done and a new
   one with the same title, priority and reminder time appears due a week later; steps are
   unticked, an attached note is still attached.
4. **Early and late.** Tick one due next Friday today: the next is the Friday after that. Tick one
   that was due last Monday, today: the next is the coming Monday, never in the past.
5. **Undo it.** Untick the done one in Done (Reopen). *Expect:* the new one made by ticking is gone.
   Tick again, tick a step on the new one, then Reopen the old: the new one stays.
6. **Month ends.** A monthly task due on the 31st: ticked in January, the next is 28 Feb (29 in a
   leap year). Known limit: it then stays on the 28th.
7. **Two computers.** On two combined computers, tick the same repeating task on both before they
   sync. *Expect:* one new task, not two.
8. **Palette.** `task rent every month` adds it; Ctrl+Enter on it in `tasks` ticks it and adds the next.

## Ledger: tags, projects and the Calendar

On Windows, a Mac and Linux. Have a Chrono project (Chrono → Settings → Projects) and, to see
meetings, a calendar address connected.

1. **Tags.** Open a task. Under Priority, type `school, urgent` in "Add a tag" and press Enter.
   *Expect:* two chips, the keyboard still in the field, and `#school #urgent` on the task's row.
   Backspace in the empty field takes the last one back; × on a chip removes it.
2. **Quick add.** Type `essay #school fri` in Add a task. *Expect:* under the field, "Fri 13 Nov ·
   #school"; the task has the tag. `fix #42` keeps its `#42` in the title (a number isn't a tag).
3. **Projects.** In a task's Project choice, pick a Chrono project. *Expect:* its name on the row.
   Choose "New project…", type a name, Enter. *Expect:* the task is in it, and the project now
   exists in Chrono (Settings → Projects) with the name as its keyword.
4. **Rename in Chrono.** Rename that project in Chrono. *Expect:* the task in Ledger shows the new
   name. Delete the project: the task shows no project (the name is kept, and comes back if a
   project of that name is made again).
5. **Narrowing.** With a few tasks tagged, press a `#tag` chip above the list. *Expect:* only those
   tasks, the chip pressed, a line under the title like "Kairo #school · 3 open · 2h 10m focused",
   and Show all to let go. A project and a tag together narrow to both. The sidebar count stays.
6. **Calendar.** Open Calendar (Ctrl+2). *Expect:* this month, today ringed, each day with its due
   tasks (two, then "+n more"), overdue days with an amber mark, meetings as "2 meetings" for the
   two weeks either side of today. Arrow keys move the day, Page Up/Down the month, Today comes back.
7. **A day.** Pick a day. *Expect:* its tasks and meetings listed beside the month (below it on a
   narrow window); tick one off, click a title to open it in Tasks. Type `call Sam !h` in "Add a
   task for this day" and press Enter: due that day.
8. **Filter in Calendar.** Press a tag chip. *Expect:* only those tasks on the grid. "n open tasks
   have no due day" says what no cell can show.
9. **Two computers.** Tag a task on one. *Expect:* the other shows the tags and project after a sync.

## Ledger: calmer rows and a slimmer panel

On Windows, a Mac and Linux, in a dark and a light theme, and once at the smallest window (720 × 520).
None of this has been looked at on a real screen yet, so it is the first look.

1. **Rows.** Open Tasks with a few tasks that have a project, tags, steps, a repeat and a reminder.
   *Expect:* the marks on each row are plain quiet text, not pills; the due day is the one in
   stronger ink (warm once overdue); only the first tag shows, with "+2" for the rest (hover shows all);
   a repeating task says "weekly" (or daily, monthly…) beside its arrow; the "25m" button has no edge
   until the row is pointed at or the keyboard is on it (always edged on a touch screen).
2. **Scanning.** Without reading, find what's due soonest in each group. *Expect:* easy; nothing on a
   row competes with the title.
3. **The panel.** Open a plain task. *Expect:* only the title, Mark done, Focus, Due, Priority, an
   "Add…" choice and, at the foot, focus time and Delete. Open a task with a tag, a project and steps:
   those show as fields.
4. **Add….** Choose Repeat, Project, Tags, Steps and Note in turn. *Expect:* each opens its field with
   the keyboard in it and is no longer offered; Reminder makes one at 9 on the due day at once.
5. **Delete stays in view.** Open the fullest task at the smallest window and scroll the panel.
   *Expect:* the foot with Delete stays at the bottom of the panel the whole time.
6. **Filters.** *Expect:* "Project" and "Tag" label their groups; a pressed chip is filled in the
   amber accent, with Show all beside the chips.
7. **Done.** *Expect:* each row ends "done 4:00 PM", with "1h 35m focused ·" before it when there was focus time.
8. **Header.** *Expect:* no small line above "Tasks"; the date starts the summary under the title
   ("Thursday 12 November · 3 due today…").
9. **Contrast and size.** Group headers, panel labels and calendar weekday names are at least 11px;
   the sidebar count and a selected row's day are readable in both themes.
10. **Putting a field away.** Open a plain task, choose Steps from "Add…" and leave it empty.
    *Expect:* a small ✕ beside the field; clicking it hides the field, and Steps is offered in "Add…"
    again. Type a step: the ✕ is gone (the step's own controls are the way out).

## Dashboard Home

On Windows, a Mac and Linux. Steps 3 to 5 start a focus session or a mode that blocks apps and moves
windows: do them only on a test copy, never on Kairo you're working in. Not yet looked at in the
real app.

1. **Title and dial.** Open Home with two tasks due. *Expect:* "Two things left today." with the
   date and time under it, and Chrono's small dial beside it with today's time on screen and the
   productive share; pressing the dial opens Chrono. Go to Settings and back: the title returns at
   once, and the dial isn't on Settings.
2. **Timeline against a real calendar.** Connect a calendar with two meetings today, one overlapping
   the other, and an all-day event. Give one task due today an estimate of 30m and set another's
   reminder for later today with an estimate. *Expect:* the day from this hour to the end of
   Ledger's working day; the time gone hatched and a line at now; the two meetings in one block
   naming both; no all-day event; the placed task at its reminder time, and still there once that
   time comes, until its estimate is up; the other drawn dashed where it fits. Change the working day
   in Ledger's settings: the timeline follows on the next refresh.
3. **Focus** (test copy). Press Focus on Start with's task. *Expect:* the focus strip above, "Focusing
   on <task> · 25 min left", and the Focus buttons gone until it ends. Turn strict mode on and press
   Start on a mode: the line under the apps says why it can't. Press Stop: the same line says "Strict
   mode: you can end this at …" (a screen reader reads it out), and it stays there over the next
   refresh while the strip goes on counting down.
4. **Join.** A meeting with a call link shows Join. *Expect:* it opens the call in its app or the
   browser; a meeting with no link has no Join. A link that only looks like a call's
   (`https://zoom.us@example.com/`) has no Join on Home and no Join row in the palette. On Linux, a
   call link that ends `.desktop` opens in the browser, not as an app.
5. **Start a mode with a layout** (test copy). Give a mode a window layout and an app, and press its
   Start under Modes. *Expect:* as choosing it in the palette: the session starts, the app opens and
   the windows move.
6. **Tick.** Tick a task on the timeline with the keyboard. *Expect:* it goes, and the keyboard is
   on the next task's tick; ticking the last puts it on the day.
7. **Paused.** Pause tracking from the tray. *Expect:* the dial says "Paused" with Resume, and Resume
   resumes it.
8. **Nothing due.** With nothing due but tasks with estimates for later days. *Expect:* "Nothing is
   due" with those tasks fitted into the gaps, each saying "tomorrow", its day or "no date", and
   Add a task. Left today says how much is free but no "planned today".
9. **After hours.** First add a meeting with a call link before the working day and another after
   it. *Expect:* the timeline reaches each one still to come, with Join, and fits no task outside
   the working day. Then, after the working day and the last meeting end. *Expect:* a larger dial with the three times in the
   timeline's place and what was done today; the small dial beside the title is gone. The apps,
   modes and anything still due stay, and Left today still says "… planned today" (as Ledger does)
   but nothing about free time.
10. **Keyboard over a refresh.** Tab to a Focus button and wait 30 seconds. *Expect:* the keyboard
    stays on it and the page doesn't scroll. Open the dashboard with the mouse: no outline until a
    key is pressed. Opened with something to start, the keyboard starts on Start with's button.
11. **Apps.** *Expect:* Chrono, Ledger, Command palette and App ring, each with its drawing, the
    last two with their keys; each opens its app.
12. **Smallest window** (720 × 520). *Expect:* one column: the day across the page, Start with and
    the rest under it; each name readable (at least 7 or so letters), its whole name shown on
    hovering it; nothing cut off, wrapped or scrolling sideways. Widen the window past 860px: the
    side column comes back beside the day, and a long name still shows its start, with the time
    after it cut short with "…" before any button is. Tab through the blocks: each focus ring shows
    in full, never under the next block or the now line. With no free time left, Left today has no
    "0m free".
13. **Light theme.** In Paper and Linen. *Expect:* the hatching, the dashed suggestions, the meeting
    blocks and the dial all readable.

## Ledger: reminders at a moment

On Windows, a Mac and Linux. None of this has been tried on a real machine yet. Needs notifications
allowed for Kairo, and Ledger's reminders on (Ledger → Settings). Use a copy that isn't your own for
the focus checks.

1. **Add one.** Open a task, choose "Reminder when…" from "Add…". *Expect:* a field "Remind when"
   with "I open…" and a box for words; the keyboard is in it; "A focus session ends" is the other
   choice. With no words typed, leaving the box saves nothing and the field can be put away with ✕.
2. **An app.** Type `notepad` (or any app you have) and press Enter, then open that app from another
   window. *Expect:* one notification "Reminder: <task>" saying "You opened <app>", within a second or
   two, not a minute. Switching away and back does not repeat it.
3. **A site.** Set the words to a site's name (say `youtube`), open it in the browser. *Expect:* the
   same, saying "You opened youtube.com". On a Mac and Linux this needs the browser extension (or, on
   a Mac, Chrome, Safari or Arc's usual tab reading) as Chrono's sites do.
4. **Several words.** Type `figma, notion`. *Expect:* either app brings the reminder.
5. **A focus session.** Choose "A focus session ends", start a focus session of a minute from
   somewhere else, and let it finish. *Expect:* "Your focus session ended" arrives with the session's
   own notice. Ending a session early (Stop) brings it too.
6. **Again.** Change the words or set the moment again. *Expect:* it reminds again; otherwise once.
7. **Privacy.** Make the app one Chrono ignores (Settings → Categories and limits → Ignore). *Expect:*
   opening it brings no reminder. Hiding its title instead: words found only in the title don't
   match, words in the app's or site's name do. A private or incognito window never matches a site.
8. **Games and away.** *Expect:* no reminder while a game is in front, or while you're away from the
   computer; one comes when you're back and open the app again.
9. **Quiet.** Switch Ledger's reminders off. *Expect:* no moment reminders either.
10. **A repeating task.** Give a repeating task a moment, tick it. *Expect:* the next one has the same
    moment and reminds again.
11. **Two computers.** Set a moment on one. *Expect:* the other shows it after a sync, and only one of
    them reminds when both are in use (the other's mark arrives with the sync).

## Ledger: what a task costs

On Windows, a Mac and Linux, in a dark and a light theme. None of this has been looked at on a real
screen yet. Some of it needs weeks of real focus sessions before it shows anything, which is on
purpose: a figure from a few days is worse than none.

1. **Estimate.** Open a task, choose Estimate from "Add…". *Expect:* a choice (No estimate, 15m, 30m,
   45m, 1h, 1h 30m, 2h, 3h, 4h, 6h, 8h) with the keyboard in it. Pick 2h. *Expect:* the row says
   "~2h" beside its other marks. "No estimate" takes it away again.
2. **Spent.** Start a focus session on that task and let some of it run. *Expect:* the row says
   "20m of ~2h" and the panel under the choice says "20m of ~2h spent on this computer".
3. **Per computer.** On a combined computer, the estimate arrives after a sync but the time spent
   there is that computer's own. *Expect:* the other one shows "~2h" with nothing spent, and says so
   if it has its own focus time.
4. **Day load.** Give two tasks due today estimates of 1h and 90m. *Expect:* under "Tasks" the line
   ends "2h 30m planned today", and the same on the dashboard's Home under Left today. Tasks with no
   estimate add nothing; done ones don't count.
5. **Past a usual day.** Only once there are five days in the last four weeks with at least ten
   minutes of focus. *Expect:* before that, only "planned today"; after it, and when the planned time
   is more than a usual day's focus, "…, more than the 3h you usually focus".
6. **Pace.** Only after five finished tasks that had an estimate and at least ten minutes of focus.
   *Expect:* in the panel of a task with an estimate, a line such as "You usually take about twice what
   you estimate." appears only when that is clearly so (about 1.3 times or more, or about half or
   less); otherwise nothing.
7. **A repeating task.** Give a repeating task an estimate and tick it. *Expect:* the next one has the
   same estimate.

## Focus modes

On Windows, a Mac and Linux. None of this has been tried on a real machine yet, and it opens apps and
blocks others, so use a copy that isn't your own and have a block list that's safe to switch on.
Modes stay on the computer they were made on.

1. **Make one.** Chrono → Focus → Modes. Type `Study`, press Add. *Expect:* a row with the name, 25m,
   "What a session blocks", and "Add an app". Change the length to 1h and the list to one of yours.
   *Expect:* each change is kept; leaving and coming back shows them. A name already used, or none,
   says so beside Add.
2. **Add apps.** Press "Add an app". *Expect:* a list of installed apps (a moment the first time),
   the one chosen appears as a chip with ✕; "Add another app" doesn't offer it again. ✕ takes one
   away.
3. **The palette.** Open the palette and type `study`. *Expect:* one row, "Study", under Modes, saying
   "1h · blocks Social · opens Word". `mode` or `modes` lists every mode. Enter. *Expect:* a focus
   session of that length starts (Chrono's Focus page and the tray show it), labelled Study; the apps
   open; and what's on the list is blocked while it runs.
4. **Its own list.** With a default block list set under Block lists, run a mode that names another.
   *Expect:* the mode's list blocks, not the default. A mode with no list blocks what any session
   you start does.
5. **Replacing a session.** Start one, then run a mode. *Expect:* the new one replaces it, as starting
   one by hand does.
6. **Strict mode.** With strict mode on and a session running, run a mode. *Expect:* it refuses and
   says strict mode is on; nothing is started or opened.
7. **An app that's gone.** Uninstall one a mode opens (or use a copy where it isn't), run the mode.
   *Expect:* the session still starts, the other apps open, nothing breaks.
8. **Block lists.** Rename the list a mode uses. *Expect:* the mode follows it. Remove the list:
   the mode goes back to "What a session blocks".
9. **Backup.** Back up and restore. *Expect:* the modes are back.
10. **A layout.** Put two of a mode's apps where you want them, save a layout from the palette, and
    choose it under Window layout on the mode. Close both apps and run the mode. *Expect:* each window
    goes to its place as it opens, within 30 seconds.
11. **Apps already open.** Move the two windows elsewhere, leave them open and run the mode.
    *Expect:* they move to their places at once.
12. **On a task.** Run the mode on a task. *Expect:* the same.
13. **Moving one yourself.** Close the apps, run the mode, and as soon as one window is in its place,
    drag it elsewhere while the other app is still opening. *Expect:* it stays where you put it.
14. **A slow app.** Use an app that takes more than 30 seconds to show its window (or one on a cold,
    busy computer). *Expect:* its window stays where it opens.
15. **By its label.** On a mode with no layout chosen, give a layout the mode's name as its focus
    label. *Expect:* the choice reads "Your “…” layout, by its focus label", and running the mode
    places the windows.
16. **Wayland.** A layout can't be saved on Wayland, so get one first: save it in an X11 session on
    the same computer, or add a setup file made on another computer (Kairo's settings, Move your
    setup). Then, on a Wayland session, open Modes, choose that layout on a mode and run it.
    *Expect:* the row says why windows can't be moved, and the session still starts.

## Quick-add: estimates and moments, and a mode on a task

On Windows, a Mac and Linux, in Ledger's add box and in the palette. Use a copy that isn't your own
for the mode on a task, since it starts a session.

1. **An estimate.** In Ledger's add box type `write essay ~2h`. *Expect:* under the box, "~2h" (with
   anything else it read), and once added the task shows "~2h" on its row and an Estimate of 2h in its
   panel. Try `~90m`, `~1.5h` and `~1h30m` (all 90 minutes). `~4m`, `~2d` and `~25` stay in the title.
2. **A moment.** Type `submit essay when gradescope`. *Expect:* "Reminds when you open gradescope"
   under the box; the task has "Reminder when… I open… gradescope" in its panel. `stretch when focus
   ends` gives "Reminds when a focus session ends". `plan when friday` reads Friday as the due day
   instead; `decide when to call mum` stays a plain title.
3. **Both, with the rest.** `essay ~2h when word fri !h #school`. *Expect:* everything read, in the
   line under the box, and every part on the task once added.
4. **The palette.** Type `task submit essay when gradescope ~1h`. *Expect:* the row says "Add task
   “submit essay”" with "~1h · Reminds when you open gradescope · In Ledger" under it, and Enter adds it
   as above.
5. **Help.** Under Ledger's add box, "Shorthand and keys" lists `~2h  ~90m` and `when gradescope  when
   focus ends`.
6. **A mode on a task.** With a mode called Study and a task "Essay draft", type `study essay` in the
   palette. *Expect:* one row, "Study · Essay draft", saying what the mode does and "counts for the
   task". Enter. *Expect:* the Study session starts (its length, its block list, its apps) labelled
   "Essay draft", and that task's focus time counts it. `study nothing` offers no row; `study` alone
   still runs it on no task.

## Old titles, and giving back space

On Windows, a Mac and Linux. Use a copy with some history in it (Chrono's demo data does), not your
own: clearing titles can't be undone.

1. **The setting.** Chrono → Settings → Privacy and data. *Expect:* "Keep window titles for" under
   "Keep history for", set to "As long as the history", with a line saying the time stays and that
   projects finding time by words in a title stop finding it before then.
2. **Longer is free.** Change it to 1 year with nothing older. *Expect:* it saves at once ("Saved.").
3. **Shorter asks first.** Choose 7 days. *Expect:* nothing changes yet; a button says "Save and clear
   titles older than 7 days". Click it, then again. *Expect:* "Saved. Older titles cleared."
4. **The time stays.** Look at an older day in Chrono. *Expect:* the same totals, apps and sites as
   before, with no window titles in the timeline's detail; days inside the window keep theirs.
5. **Projects.** A project that found its time by a word in a title no longer finds it for days older
   than the window; ones that go by a site or app are unaffected.
6. **History keeps its own setting.** "Keep history for" works as before (shorter asks to confirm and
   deletes), and the two don't interfere: titles can be kept for less time than the history, not more.
7. **Space.** Erase a lot (a long range), or set history to 30 days with months recorded. *Expect:* the
   data folder's `kairo.db` gets smaller once a fifth or more of it was free (a moment's pause is
   normal); small deletes leave it alone.
8. **Backup.** Back up and restore: the title window setting comes back with the other settings.

## Ledger: Plan the day

On Windows, a Mac and Linux, in a dark and a light theme, once before five o'clock and once after (or
change the computer's clock). None of this has been looked at on a real screen yet. Needs a few tasks:
one overdue, two due today (one with an estimate), one due tomorrow.

1. **The tab.** Ledger's sidebar has Plan between Done and Settings; Ctrl+5 opens it and Settings is
   now Ctrl+6 (Ctrl+1 to 4 as before). The tab's title and the page title read "Plan the day" before
   five and "Wrap up the day" after, under today's date.
2. **The morning.** *Expect:* a line such as "3 to do · 2h planned today" (and "…, more than the 3h
   you usually focus" once there's enough history), then "To do today" with the overdue and today's
   tasks only, "Overdue" in warm text, an estimate or time spent beside each, and Tomorrow and Later at
   the end of the row. Nothing upcoming, nothing done.
3. **Tomorrow.** Press Tomorrow on one. *Expect:* it leaves the list, is due tomorrow in Tasks and
   Calendar, and its reminder (if it had one) moved a day on at the same time. The line under the list
   says what tomorrow already holds. The keyboard goes to the row that took its place.
4. **Later.** Press Later. *Expect:* it has no due day any more (in Tasks it's among the undated), and a
   reminder that had already passed is gone; one still to come stays.
5. **Done and open.** The round tick marks a task done, as everywhere; its title opens it in Tasks.
6. **Move all.** With two or more left, "Move all to tomorrow" asks for a second click, then moves them.
7. **The evening.** After five: the line says "N done · Xm focused · M left", the list is "Left over",
   and "Done today" lists what was finished with its focus time. With nothing left: "Nothing due today or
   overdue." and everything due is done.
8. **From elsewhere.** Home shows "Plan the day" (or "Wrap up the day") under Left today while
   something is due; it opens Ledger on Plan. In the palette, `plan` (or `wrap up`, `carry over`) offers
   the same, named for the hour.
9. **Strict focus and sync.** Moving a task is an ordinary plan change: it reaches a combined computer
   like one made in the task's panel.
10. **Free time.** Before five, with a calendar connected, give two tasks due today an estimate (say
    90 minutes and 2 hours) and have a meeting later today. *Expect:* under the lead line, "… free
    today, next 11:00 am – 1:00 pm" (the hours between 9 and 6 that the meetings leave), and a "Put at
    …" button on each task with an estimate that fits. Press one. *Expect:* the row shows that time
    instead of the button, the task has that reminder (Ledger's panel shows it), and the free-time
    line and the other task's suggestion move to what is left. With no calendar connected, the whole
    working day counts as free. A task with no estimate never shows a button. After five, or with
    nothing due, there is no free-time line.
11. **Working day.** In Ledger's settings, under Planning, set the working day to 13:00–15:00 (with
    nothing planned in it). *Expect:* the Plan view's free time shrinks to that window, and a task
    is only offered a slot inside it. Set the end before the start, or under an hour after it.
    *Expect:* it won't save and says why. With two computers combined, the other follows.
12. **Plan nudge.** In Ledger's settings, turn on "Ask me to plan the day", with a task due today and
    the morning reminder time a minute away. *Expect:* a notification "Plan the day?" with "N to do
    today" (and how much is planned, if estimates are set), once; none again that day, even after
    restarting Kairo. None with nothing due, from five o'clock on, or with reminders off (the switch
    greys out). With two computers combined, only one of them asks.
13. **T and L.** On the Plan view, focus a task (Tab or the arrow keys) and press T. *Expect:* it moves
    to tomorrow, and focus lands on the next task. L puts it off with no day. Ctrl+T and other keys do
    nothing; the line under the list says "On a task: T tomorrow · L later".
14. **Tomorrow's free time.** With a task due tomorrow that has an estimate (and a meeting tomorrow, if
    you can), open Plan, before or after five. *Expect:* under "Tomorrow already has …", a line "…
    free tomorrow, next 9:00 am – …" and tomorrow's tasks listed, each with "Put at …" (the first gap
    it fits) or, once set, the time. Press one. *Expect:* its reminder is that time tomorrow and the
    other tasks' times move to what is left.

## Windows: Alt+Space as the shortcut

1. In Kairo's settings, press Change beside the palette's shortcut and press Alt+Space. *Expect:*
   Windows' window menu (Restore, Move, Minimize…) does **not** open, the keys show Alt Space, and
   it saves. Pressing Alt+Space afterwards, anywhere, opens the palette.
2. Press Cancel, or Esc, and then Alt+Space in Kairo's own window. *Expect:* the window menu opens
   as it always did (the hook is on only while recording).
3. If another program already uses Alt+Space (PowerToys Run, Flow Launcher, Raycast…), saving says
   so and the old shortcut stays.

## Ledger and dashboard, second critique round

On Windows, a Mac and Linux, in both themes. No focus session involved: don't press Start.

1. **Ticking keeps your place.** Tick a task with Space, wait for the 30-second refresh. *Expect:*
   the keyboard stays on the same row, never jumping to the top.
2. **Overdue.** A task due yesterday: a short red ribbon over its tick, the "Overdue" heading in
   red, its date chip plain grey.
3. **Start.** Hover a task. *Expect:* "▶ 25m" (your ring's length), not just ▶.
4. **Shorthand and keys.** Under Add a task, open "Shorthand and keys". *Expect:* a small two-column
   sheet. Type `Essay tomorrow !h`: the preview isn't read aloud at every key.
5. **All done.** Tick every task. *Expect:* "All done. Nothing left open." above the Done fold.
6. **Esc.** Open a task, open its due-day calendar, press Esc. *Expect:* only the calendar closes;
   Esc again closes the panel.
7. **Light theme notes.** Click into a note's sheet. *Expect:* its outline clearly visible.
8. **Settings.** Grouped under Your apps, Kairo, Shortcuts, Data and computers; type in Find a
   setting to filter. Flip Suggestions: "Saved" appears beside it for a moment. Change the
   palette shortcut and press Ctrl+Tab: it says Tab can't be used. Set the ring's Focus length to
   2: "Between 5 and 240 minutes" beside the field, the old value back.
9. **Checkboxes** (ring editor, switches) show an outline in the app's colour under the keyboard.

## Ledger and dashboard, fourth critique round

On Windows, a Mac and Linux, in both themes. Steps 1 and 2 start a focus session that blocks apps:
do them only on a test copy, never on Kairo you're working in.

1. **Stop by keyboard** (test copy). Start a focus from a task, then with the keyboard: Tab to the
   list, → on the running task. *Expect:* Stop has the keyboard; Enter stops it. With strict mode
   on, Stop says "Strict mode: Stop works again in 30 s", counting down, then "press Stop again".
2. **The panel** (test copy). Open a task. *Expect:* "Mark done" and "▶ Focus 25 min" under the
   title, "Blocks distracting apps" under them; while it runs, "Stop focusing". No × beside "No due
   day". The panel opens level with its card.
3. **Start's words.** Hover ▶ 25m. *Expect:* "Focus 25 min: blocks distracting apps".
4. **Ledger's top.** Find a task sits beside the Tasks title (Tasks only). The hint under Add a
   task shows only while adding; "Shorthand and keys" is under the list.
5. **Notes.** Delete on a note in the list deletes it (Undo brings it back). The buttons read "All
   notes in a window" and "This note in a window".
6. **Home.** With a task due: a round tick beside it ticks it off. At 18:00 with something
   overdue, the greeting says "Good evening, 1 overdue."
7. **Settings.** Your apps lists Chrono and Ledger only. Type "theme" in Find and press Enter: the
   theme dropdown gets the keyboard. Sections sit closer together.
8. **Ring.** Reorder it, press Reset. *Expect:* "Reset to Kairo's order · Undo"; Undo puts yours
   back. While the ring editor has the keyboard, changing a setting from the palette doesn't take
   the keyboard out of it.
9. **Updates.** Press Check for updates. *Expect:* "Checking…", then the answer beside the button
   as well as in a notification.

## Ledger and dashboard, third critique round

On Windows, a Mac and Linux, in both themes. No focus session involved: don't press Start.

1. **Several deletes.** In Tasks, press Delete on three tasks in a row with the keyboard. *Expect:*
   the keyboard stays on the list each time, the line says "Deleted “…” and 2 more · Undo" and
   fades after about 8 seconds; Ctrl+Z (⌘Z) brings them back one at a time, latest first.
2. **Start shows.** Every open task shows "▶ 25m" in grey, Ledger's colour under the pointer. No
   Rename bubble on task cards; F2 renames.
3. **Reminders.** A task with none shows "+ Add a reminder"; pressing it sets 09:00 on its due
   day (or the next 9 o'clock), with the day, time and × to clear.
4. **Find a task.** Press / in Tasks: the keyboard lands in Find a task; typing narrows the list,
   "No tasks match…" when nothing does, Esc clears it.
5. **Notes.** The list is one Tab stop: ↑/↓ move, F2 renames. The note's toolbar: writing tools,
   then Pop out, Pin and, set apart, Delete. The welcome tips are three short lines.
6. **Ledger Settings.** Flip "Remind me of tasks": "Saved" shows for a moment.
7. **Tabs.** Ctrl+1 Home, Ctrl+2 or Ctrl+, Settings; ← → on the tabs.
8. **Settings.** Combine computers shows its two ways and a folded "What's shared". Stop combining
   asks in words, with "Keep combining" focused. Groups: Your apps, Kairo, Palette and ring, Data
   and computers. Changing the theme says "Saved".
9. **Restore** (on a test copy only, with a backup of real data first): the warning names Ledger's
   tasks and notes, and the notes come back from the backup.

## Ledger notes, looking finished

1. **None open.** In Notes with no note open. *Expect:* "Pick up where you left off" with the three
   notes edited last as cards, + New note and a tip under them; with no notes, the book and + New.
2. **Empty note.** Press + New note. *Expect:* a faint prompt ("# A title…") that goes as you type.
3. **Ruled lines.** Write a dozen lines and scroll. *Expect:* a faint rule under every line of text,
   staying under it as you scroll, at both window sizes and in both themes.
4. **Delete.** Press Delete. *Expect:* no question; the note goes, with Undo at the window's foot.

## Palette: time charts on Enter

1. Type an app's name, then `<app> this week`. Point at the "<app> this week" row and move over
   the others. *Expect:* no chart, nothing moves. Press Enter (or click it). *Expect:* the chart,
   the row saying "Enter again to open this week in Chrono"; moving the pointer leaves it. Enter
   again opens the week in Chrono. Arrow to another row. *Expect:* the chart goes.
2. Type `yesterday` and `focus 25`. *Expect:* their cards show as the row is selected, as before.

## VirusTotal

On Windows, a Mac and Linux. Needs a free key from virustotal.com → profile → API key.

1. **Key.** Settings → VirusTotal: paste the key and press Test key. *Expect:* "✓ Works…". The field
   then shows "Saved…", never the key. A wrong key says VirusTotal didn't accept it.
2. **No key.** Remove it (clear the field), then type `scan` in the palette. *Expect:* the window says
   to add a key, with a button to Kairo's settings.
3. **A known file.** With the key back, drop any installer from Downloads on the scan window.
   *Expect:* "Checking…", then "● N of M engines flag it" and Full report ↗ opening virustotal.com.
4. **A hash.** In the palette, `vt 275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f`
   (the harmless EICAR test file). *Expect:* the window opens on it, red, with detection names.
5. **A link.** Paste `https://example.com` and Check. *Expect:* green, "0 of N".
6. **An unseen file.** Make a text file with a few random words and drop it. *Expect:* "VirusTotal
   hasn't seen this file…" with Upload and scan / Not now; nothing is sent until Upload. Upload it.
   *Expect:* "Scanning…", then a verdict within a minute or two.
7. **The limit.** Check five things quickly. *Expect:* "VirusTotal's free limit: try again in a
   minute" rather than a failure.

## Speed test

On Windows, a Mac and Linux. Uses up to about 100 MB of data.

1. **Run.** Type `speed test` in the palette. *Expect:* a Speed test window that waits, saying "Uses
   up to 100 MB of data." with a Start test button. Click it. *Expect:* "Measuring ping…", then "Testing download…" with Download filling in and its box outlined,
   then upload, then "Done", ping and jitter in ms, "Cloudflare · " and a place code, and "Used
   about N MB" (at most 100).
2. **Again.** Run again is greyed while a test runs; once done it clears the figures and runs
   another. Typing `speed test` again while the window is open starts nothing.
3. **Offline.** Turn off Wi-Fi and Run again. *Expect:* "Couldn't reach the speed test. Check your
   connection." Closing the window mid-test stops it.

## Palette: web search

On Windows, a Mac and Linux. Open the palette.

1. **Shortcuts.** Type `yt lofi beats` and press Enter. *Expect:* "Search YouTube for “lofi
   beats”" first, and YouTube's results open in your browser. Try `g`, `ddg`, `w`, `gh` and
   `maps` the same way.
2. **Fallback.** Type something nothing matches, like `zzqx tickets`. *Expect:* one row, "Search
   the web for “zzqx tickets”", which opens Google.
3. **Apps first.** With an app whose name starts like a shortcut (GitHub Desktop for `gh`),
   type just `gh`. *Expect:* the app, not a search.

## Palette: windows

On Windows, a Mac and Linux. Open a few windows first: a document, a browser, a folder.

1. **Find one.** Open the palette and type a word from a window's title. *Expect:* it shows
   under Windows, with its app's name and icon. Press Enter. *Expect:* that window comes to the
   front.
2. **Minimized.** Minimize that window, then find it again and press Enter. *Expect:* it comes
   back.
3. **By app.** Type an app's name, like "explorer" or "finder". *Expect:* the app first, its
   windows just under.
4. **All of them.** Type `windows`. *Expect:* your open windows, most recently used first, at
   most 8, and none of Kairo's own.
5. **Close.** Type something into a document without saving, find its window, press Ctrl+Enter
   (⌘+Enter on a Mac). *Expect:* the footer said "Close window", and the app asks whether to
   save rather than closing outright.
6. **Commands win.** With a window titled like a command, `focus 25` and `12*7` still lead with
   the focus session and the answer.

**Windows only:** from a terminal, `kairo.exe --list-windows` prints what the palette would
list, without touching any window.

**Mac only:** open an app's Settings window and close it, then type "settings". *Expect:* no
row for the closed window. Open two Finder windows on the same folder, pick the second's row
and press Enter. *Expect:* that one comes forward, not the first.

**Mac only:** turn Kairo off under Privacy & Security → Accessibility. *Expect:* Enter still
brings the window's app forward, and window rows have no "Close window".

**Linux, X11:** type `windows`. *Expect:* no panel or desktop among them.

**Linux:** on GNOME's Wayland session, the Windows section appears after the first log out and
back in following the update. On KDE Plasma's, it works straight away.

## Palette: calculator

On Windows, a Mac and Linux. Open the palette.

1. **Maths.** Type `12*7+3`. *Expect:* "87" first, under Calculator. Press Enter and paste
   somewhere. *Expect:* 87.
2. **Units.** Type `5 km in mi`. *Expect:* "3.10686 mi", with "5 km in mi" underneath. Ctrl+Enter
   (⌘+Enter on a Mac) copies 3.10686; the footer said "Copy number".
3. **Shorthand.** `30 c in f` gives 86 °F; `2 gb in mb` gives 2000 MB.
4. **Searches stay searches.** `focus 50`, `14 oct`, `2026-10-30` and `2026` show what they did
   before, with no Calculator row.
5. **Stuck-on units and heights.** `5km in mi`, `72f in c`, `5'10 in cm` and `6ft 2 in cm` give
   3.10686 mi, 22.2222 °C, 177.8 cm and 187.96 cm.
6. **More periods.** `youtube last 7 days`, `youtube last 30 days` and `youtube this year` each show
   an answer with a chart (months for the year) and a comparison with the stretch before.
   `youtube this month vs last week` says "… vs last week"; its row reads "… this month vs last week".

## Palette: what was I doing at a time

On Windows, a Mac and Linux, with some hours of history from yesterday or today.

1. **The row.** Open the palette and type `3pm` (or a time earlier today or yesterday). *Expect:* a
   row "What was I doing … at 3:00 pm?" and nothing about which apps were open. Type `yesterday 3pm`,
   `friday morning` and `what was I doing at 2pm yesterday?`. *Expect:* the same kind of row for each.
   A time still to come today (say `11pm` in the morning) means last night's.
2. **The card waits.** Select the row. *Expect:* no card yet. Press Enter. *Expect:* a card with the
   moment's date and time, then a line for the stretch it fell in (marked) and up to two stretches
   before and after, each with a time range and a length. Press Enter again. *Expect:* Chrono opens
   on that day.
3. **Titles hidden.** *Expect:* only app and site names and lengths, and the note "Window titles are
   hidden. Show them in Kairo's settings."
4. **Titles shown.** In Kairo's settings, under the palette, turn on "Show window titles when I ask
   what I was doing at a time". Ask again. *Expect:* each line carries its window title after the
   length, and the note is gone. In a focus session or a meeting, the card says so (a meeting's name
   only with titles on). Turn it off and ask again. *Expect:* titles gone.
5. **Privacy rules.** A moment when an Ignored app was in front shows nothing of it. One in an
   app set to Hide title shows the app and its time with no title, even with titles on. Titles older
   than the "keep titles for" setting are blank.
6. **Away and nothing.** A moment when you were away says so; a time before Kairo started says
   "Nothing was recorded then."
7. **Searches stay searches.** `focus 25`, `timer 3pm`, `night`, `2026` and `chrome` don't give the
   row. `14 oct` and `yesterday` still give their day.
8. **From the palette.** Type `window titles`. *Expect:* a settings row "Window titles in “what was I
   doing”" showing On or Off; Enter flips it, and asking about a time again shows or hides titles.

## Palette: recap and last used

1. **Recap.** Type `recap`, `how was my day`, `how was yesterday` and `recap tue`. *Expect:* a row
   "How was today?" (and so on) with that day's card (time on screen, productive share, focus
   sessions, the day as a strip) shown as the row is selected; Enter opens that day in Chrono.
2. **Last used.** Type `when did I last use` and the name of an app or site you use (for example
   `when did I last use chrome`), or `last used youtube`. *Expect:* a row "When did I last use …?"
   with nothing about when; press Enter. *Expect:* a card titled with the app, "Last used: Yesterday,
   3:45 pm", and up to four stretches, newest first, each with its day and time and how long; a
   minute of glancing isn't counted as a use. Window titles show only with the setting on.
3. **Not a search.** `last week`, `last tue`, `recapping` and plain app names don't give these rows.
   **Long ago.** Ask about an app last used more than 30 days back. *Expect:* its row and card, with
   its last use months ago; `<that app> this week` still offers nothing for it.
4. **Tasks done.** Tick off two tasks in Ledger, then type `recap`. *Expect (macOS, Linux):* the card
   adds "Tasks done 2"; `how was` a day with none ticked off shows no Tasks done. *Windows:* the
   same in the native palette; check the four stats fit across the card.

## Any system: capture

1. **Off at first.** Kairo's settings, Palette and ring, Capture. *Expect:* "No keys" and Set keys;
   pressing Alt+Shift+C in another app types as it always did.
2. **Setting keys.** Set keys, press Alt+Shift+C. *Expect:* "Saved. Alt+Shift+C captures what you
   copied from anywhere." and Turn off beside Change. The palette's or the ring's keys are refused
   ("Ctrl+Space opens the command palette."), and capture's keys are refused for them.
3. **A line.** In a browser, copy a short line ("Call Leo about the invoice") and press the keys.
   *Expect:* "Added to Ledger" with the line; Ledger, if open, lists it at once, with no due day
   read from words like "tomorrow". Click the notification while it's on screen. *Expect:* Ledger
   opens on that task.
4. **More than a line.** Copy a paragraph or several lines and press the keys. *Expect:* "Saved as
   a note" with its first line; clicking opens the note in Ledger.
5. **Nothing copied.** Copy an image (or clear the clipboard) and press the keys. *Expect:* "Nothing
   to capture: copy some text first." and nothing added.
6. **Over a game.** In a full-screen game, press the keys. *Expect:* only the notification; the game
   keeps the keyboard and no window opens.
7. **From the palette.** Type `capture` in the palette. *Expect:* "Capture what I copied" first;
   Enter keeps the clipboard as above. With nothing copied, the row says so.
8. **Turn off.** *Expect:* "No keys" again, the keys back to other apps, and Set keys focused.
9. **Linux on Wayland.** Add a desktop shortcut that runs `kairo --capture`. *Expect:* as 3 and 4.
10. **As typed.** Turn on "Read a copied line as I'd type it in Ledger", copy "Call Leo tomorrow
    !high" and capture it. *Expect:* "Call Leo", due tomorrow, high priority. Off again, the same
    copy is kept word for word.
11. **During focus.** Start a focus session on a task with no note, copy a paragraph and capture it.
    *Expect:* "Saved as a note" with ", on “<task>”"; the task shows the note. A second paragraph is
    a note of its own; the task keeps the first.

## Ledger: a reminder's Start focus

1. **One task.** Set a task's reminder a minute ahead. *Expect:* "Reminder: <task>" with a
   "Start focus (25 min)" button. Clicking the notification opens the task in Ledger; the button
   starts a 25-minute session on it (Chrono's Focus page and the palette show it running).
2. **A session already running.** Do it again during a session. *Expect:* "A focus session is
   already running." and the session as it was.
3. **Several tasks.** A morning reminder for two or more tasks ("Due today: Essay and 1 more").
   *Expect:* no button, and a click doesn't open a task.

## Ledger: the Plan nudge

1. **Clicking it.** With reminders and "Ask me to plan the day" on and something due, set the
   morning time a minute ahead. *Expect:* "Plan the day?"; click it while it's on screen. *Expect:*
   Kairo's window opens on Ledger's Plan. From the Windows Action Center it only tells, no click.
2. **Wrapping up.** Turn on "Ask me to wrap up the day", set the working day to end a minute ahead
   (or at five or later), with a task done today or one left. *Expect:* "Wrap up the day?" with
   "1 done · 2 left"; clicking it opens Plan's "Wrap up the day". It comes once an evening, not
   before five, not from eleven, and not with nothing done or left.

## Two computers combined

Use two machines (any systems) with the same cloud drive.

1. On each, Kairo's settings → Combine computers → Use a folder instead, and pick the **same** synced folder.
2. Wait 5–10 minutes for the drive to sync. *Expect:* each lists both computers, and Today on
   each adds up both.
3. **Showing switch.** In the sidebar, pick "This one". *Expect:* only that computer's time.
4. **Shared choices.** Change a site's category on one. *Expect:* within about 10 minutes, the
   other shows the same category.
5. **Use another folder** on one computer. *Expect:* its folder leaves the old location, and the
   other computer drops its time on its next sync.
6. **Stop combining** on one. *Expect:* each shows only its own time again.

## Linking with a code

Use two machines (any systems), both online, neither combining through a folder.

1. **Show a code.** On the first, Kairo's settings → Combine computers → Link a computer.
   *Expect:* a code like `K7QX-49MP` in a mono face, "Type this on your other computer. It works
   once, for 10 minutes." and a countdown.
2. **Type it.** On the second, Enter a code, type it in lowercase with a space instead of the
   dash, and Link. *Expect:* "Linking…", then "Linked with" the first computer's name; the
   first says "Linked with" the second's. Within a minute both list both computers, and Today
   on each adds up both. The sidebar's Show menu appears on both, reading All computers, and
   opening it lists This one and the other computer by name, without clicking away and back.
3. **Shared choices.** Change a site's category on one. *Expect:* the other takes it within
   about 5 minutes.
4. **A wrong code.** Link a computer on the first again, and on a third machine (or the second
   after Stop combining) type the code with its last character changed. *Expect:* "That code
   didn't match, or it's been used. Make a new one on the other computer." on the one typing,
   and "That code didn't match. Make a new one." on the one showing it. The right code no longer
   works either.
5. **Running out.** Show a code and wait 10 minutes. *Expect:* "The code ran out. Make a new
   one."
6. **Offline.** Turn the network off on one for a sync round (5 minutes). *Expect:* tracking
   carries on, and Settings says "Last synced … Can't reach Kairo's relay right now." until
   the network is back.
7. **Stop combining** on one. *Expect:* each shows only its own time after the other's next
   sync.
8. **Unlink every computer.** Link both again, then on the first, Unlink every computer → Unlink every computer. *Expect:* a new
   code shows at once; at its next sync the second says "This computer was unlinked. Enter a
   new code to combine again." and only its own time shows.

## Any system: backup and restore

1. Kairo's settings → Your data → Back up everything; save the file.
2. Restore it on another computer (even another system). *Expect:* a confirmation, a restart, and
   the history, categories, limits and goals of the backup, with this computer's palette shortcut
   kept.

## Any system: pomodoro cycles

1. **A cycle.** On the Focus page, tick Pomodoro, pick 15m and press Start focus. *Expect:* the
   timer's heading says "Focus · in progress · round 1 of 4". Open an app on the block list during
   the round. *Expect:* it is blocked as in any session.
2. **A break.** Let the round run out (or use a test copy with a short round). *Expect:* a
   notification "Round 1 done", and a "Break · 5m left" card on the Focus page with Skip break and
   End pomodoro. The app from step 1 now opens without being blocked.
3. **The next round.** Let the break run out with you at the computer. *Expect:* "Break over.
   Round 2 of 4." and blocking is back on. Leave the computer for 3 minutes before a break ends.
   *Expect:* the card says "Break over. The next round starts when you're back." and the round
   starts at your first input.
4. **Skip and end.** Press Skip break on a break. *Expect:* round 2 starts at once. End early
   during a round, or press End pomodoro on a break. *Expect:* the cycle is gone and the wrap-up
   shows a Pomodoro part with the rounds, focus time, breaks and nudges.
5. **The palette.** Type `pomodoro 50 10 essay`. *Expect:* "Start a pomodoro" with "50m rounds,
   10m breaks · Labelled “essay”". On a break, `skip` offers "Skip the break" and `end focus`
   offers "End the pomodoro".

## Any system: clipboard history

1. **Copies appear.** Copy three different pieces of text in other programs, then type `clip` in
   the palette. *Expect:* the three, newest first, each with how long ago and its size, then
   "Clear clipboard history". Copy five more. *Expect:* `clip` shows the latest five, then "Show
   all 8 copies". Press Enter on that row, or type `clip` and a space. *Expect:* a Clipboard
   bubble with all eight; typing part of one narrows them; Backspace on an empty input leaves.
2. **Put one back.** Press Enter on the oldest. *Expect:* the palette closes, and pasting gives
   that text. Open `clip` again. *Expect:* it is now at the top, not repeated.
3. **Not in ordinary searches.** Copy a word, then type that word in the palette without `clip`.
   *Expect:* no "Clipboard" rows.
4. **Clear and off.** Choose "Clear clipboard history". *Expect:* `clip` says "Nothing copied
   since Kairo started", and the text still on the clipboard doesn't come back. In Kairo's
   settings (the dashboard), untick Remember what I copy, copy something, and type `clip`. *Expect:* "Clipboard
   history is off". Tick it again. *Expect:* what was copied while it was off is not listed.
5. **Gone on quit.** Copy something, quit Kairo from the tray, start it and type `clip`. *Expect:*
   "Nothing copied since Kairo started".
6. **Linux (Wayland).** Copy text and type `clip`. *Expect:* either the copy, or the empty note if
   the desktop refuses clipboard reads from a background program.

## Any system: system commands

Do these on a machine with nothing unsaved. Don't run them in a test copy on a machine that is
doing something else.

1. **Lock.** Type `lock` and press Enter. *Expect:* the screen locks at once; signing back in finds
   Kairo still running.
2. **Sleep.** Type `sleep` and press Enter. *Expect:* the computer sleeps (a Windows laptop with
   hibernate on still sleeps, it doesn't hibernate) and wakes with a key.
3. **Asking twice.** Type `shut down` and press Enter. *Expect:* nothing shuts down; the row now
   says "Confirm: shut down" in the warm colour with Cancel under it. Press Esc, open the palette
   and type `shut down` again. *Expect:* it's a plain "Shut down" row again. Press Enter, then type
   `x`. *Expect:* the confirmation is gone. Do the same for `restart` and `log out`.
4. **Doing it.** Type `restart`, Enter, Enter. *Expect:* the computer restarts; with a program that
   has unsaved work open, Windows or macOS asks about it first and doesn't force it. Try `log out`
   the same way. On a Mac, the first time: macOS asks to let Kairo control System Events; allow it.
5. **Kill.** Open a browser with several windows and type `kill ` and part of its name. *Expect:*
   its row with how many processes it has; Enter ends them all. Try a program that runs as
   administrator. *Expect:* "Couldn't end <name>. It may be running as administrator."
6. **Never listed.** Type `kill kairo`, `kill system` and `kill webview`. *Expect:* none of them
   offers Kairo, the web view or a system process.
7. **Two letters.** Type `re`, `sh`, `lo` and `sl`. *Expect:* no system rows; three letters of a
   word (like `res` or `shu`) offer them below the apps.
8. **Linux.** `lock`, `sleep` and a shut-down confirmation on a desktop with systemd. *Expect:* as
   above; on a desktop without `loginctl`, the lock row says it couldn't.

## Any system: meetings, the weekly review and the critique fixes (1.31.59 to 1.31.63)

On Windows, a Mac and Linux. Connect a calendar first (Chrono's Settings, Calendar) with a few
meetings today and some from last week. No focus session involved except where said.

1. **Meetings on Today.** Open Chrono's Today. *Expect:* a quiet lane of bars under the focus lane,
   one per meeting, a Meetings figure among the smaller stats, and Longest focus and Distracting as
   the two larger ones. Hover and Tab to a bar. *Expect:* its name, time and length; a visible ring
   on focus. Look at a day from last week. *Expect:* its meetings too, older than two weeks as well.
2. **Forgetting.** In Chrono's Settings, Calendar, press Forget past meetings. *Expect:* it asks to
   press again; then past days lose their bars, today's later meetings stay.
3. **Asking about meetings.** In the palette type `meetings this week`. *Expect:* an answer with a
   total and a bar a day, and no "daily limit" row. On Windows, also check the same on the native
   palette.
4. **The weekly review.** In Ledger press Ctrl+6 (or Review). *Expect:* four steps: the week, what
   slipped (overdue, or moved to a later day twice or more), next week, Finish. Use Do it, No day
   and Delete on a slipped task, then Undo. Pick up to three tasks for one day of next week.
   Up and down arrows move between rows. Press Done reviewing. *Expect:* a tick on the Review tab,
   and "Reviewed" with how many things next week holds. Settings is now Ctrl+7.
5. **The review nudge.** In Ledger's settings tick Offer a weekly review and press Send a test.
   *Expect:* a notification, "Review the week?"; clicking it opens Ledger on Review.
6. **Scanning a link.** In the scan window paste `https://example.com/never-seen-` plus random
   letters. *Expect:* "VirusTotal hasn't seen this link" with Scan this link and Not now, and
   nothing sent until you press Scan this link. Paste `hello there`. *Expect:* a line under the
   field, your text kept, no result card. A line under the field always says what is sent where.
7. **The palette's selection.** Move down the results. *Expect:* the selected row has a bar on its
   left as well as a tint; a tile has an outline. On a time chart row the footer says "Show" until
   the chart is open, then "Run". On Windows, check the native palette draws the same.
8. **The ring.** Open the ring. *Expect:* the two segments beside the lit one are named, and each
   segment shows its key (1 to 9). Hover a segment on a Mac or Linux: a pointer and an outline.
   Press a number. *Expect:* that item opens. **Windows only:** the names and numbers are drawn
   natively and were never seen when written: look for overlap with marks and the lit name.
9. **The blocked window in strict mode.** With strict mode on, start a focus session, open a
   blocked app and press Allow 5 minutes. *Expect:* the button stays focused and dims, a line says
   to try again in so many seconds, and after the wait the button says Confirm. Press Tab and
   Enter: it works from the keyboard.
10. **The note pop-out.** Open a note's ⋯ menu from the keyboard (down arrow on ⋯), choose Keep
    above other windows. *Expect:* focus goes back to ⋯, and Esc and Ctrl+N still work. Write a
    note longer than the window. *Expect:* its lines stay aligned with the text on the paper.
11. **The speed test.** Open it and press Stop during the download. *Expect:* it stops, says
    "Stopped.", keeps the figures it had, and the button says Run again.
12. **Settings.** Open Kairo's Settings. *Expect:* it opens on Look and upkeep; Your apps is last.
    Type `shortcut` in Find. *Expect:* the palette, Capture and ring blocks, and a count. Type
    `startup`: Start with Windows (or Start at login).
13. **Colour in both themes.** In Chrono's Today and Week, in the dark and the paper theme, look at
    the grey (neutral) time in the timeline and the legend dot. *Expect:* visible against the
    ground, not nearly the same as the track.
14. **Focus settings in one place.** In Chrono open Focus and open "Set up focus". *Expect:* six
    folds, Blocking (open: the three switches, and how it works), Rest reminders, Rounds and breaks,
    Schedule, Block lists and Modes, each opening on its own; Settings no longer has a Focus group.
    Flip Strict mode and pick a rest time. *Expect:* the rest time says Saved, which goes after a few
    seconds, and both are as set after a restart. Search `rest` in Kairo's Settings. *Expect:* it
    opens Focus with the right fold open. With the folds closed, each header says what it holds:
    Blocking "On" or "On · strict", Rest reminders "Every 1 h", Rounds "On" or "Off", and the counts
    ("2 schedules", "1 list", "None") for the rest. Pick a Pomodoro length. *Expect:* "Saved" goes
    after a few seconds, and Show me jumps to the "Rounds with breaks" box. In the palette type
    `strict blocking`. *Expect:* its row says "Chrono's Focus page", and Enter opens Focus with the
    switch in view. Type `focus blocking` and press Enter. *Expect:* it flips from the palette as before.
    In Kairo's Settings, search `strict`. *Expect:* "Strict mode" takes you to the Focus page.
15. **Speed test, Scan and the palette's ends.** Type `speed test`. *Expect:* the window opens
    saying "Uses up to 100 MB of data." with Start test, and nothing runs until you click it; press
    Stop mid-test and the keyboard moves to Run again. In the Scan window, check a link one engine
    flags. *Expect:* "Probably fine" with a tick in an open ring, not the clean tick; a failed
    check shows a question mark, not the "!" of Suspicious; a file over 32 MB has Remove. In the
    palette (Windows and web), press Ctrl+End then Ctrl+Home. *Expect:* the last, then the first
    result is selected; plain Home and End still move the caret in the box.
16. **A smaller build (1.31.70) and a quieter rhythm.** Install it. *Expect:* Kairo starts, tracks,
    and the palette opens as fast as before; the installed exe is about 18 MB, not 26 (check
    `kairo.exe` in its folder). In Chrono's Focus page the order is the timer, tasks, Recent
    sessions, then Set up focus last, and on Today and Week the Projects and Notes sections sit
    closer to what is above them than the leading sections do. Say if it reads as one clump.
17. **Review, on a Monday morning.** Open Review before 5 pm on a Monday. *Expect:* "Last week" and
    "the week before", not "This week". Press "Do it" on a slipped task. *Expect:* the keyboard
    stays on a button in the list, not on the page. In the note pop-out, type a search. *Expect:*
    a screen reader says how many notes match, or "No notes match".
18. **Your own palette commands (1.31.71).** In Kairo's Settings, under Palette and ring, add
    "Your commands": a link called `gh` (type `github.com`), a folder called `tax` (a real path,
    with or without quotes) and a text called `sig` (two lines). *Expect:* each appears in the list,
    and Add clears the form. In the palette type `gh`, `tax` and `sig`. *Expect:* each row is
    under "Commands" with a line saying what it does (the folder row has the folder's icon); Enter
    opens the link, opens the folder, and copies the text with its line break (paste it to check).
    Type `ta`. *Expect:* `tax` shows from its first letters. Try a link `file:///C:/Windows` and
    `javascript:1`. *Expect:* turned down, saying a link starts with http://. Add a second
    command with the same name in other case. *Expect:* "There's already a command called…". Delete
    the folder, then run `tax`. *Expect:* "Couldn't open it: it was moved or deleted." Search
    `custom` in the palette. *Expect:* "Your commands" takes you to its name box. Back up and
    restore. *Expect:* they are still there. On Linux and a Mac, also try an app's path.
19. **Quiet hours, the file picker and shared commands (1.31.72).** In Chrono's Settings, under
    Privacy and data, add a Quiet hours window starting two minutes from now, for 15 minutes,
    today's day only. *Expect:* within a few seconds the tray says "Resume tracking" and Today stops
    growing; the palette's "resume tracking" works, and tracking then stays on for the rest of
    that window. Add one that started a minute ago and ends in an hour and one across midnight
    (22:00 for 8 hours). *Expect:* the list shows 22:00–06:00; at night tracking pauses and
    resumes itself at 06:00. Remove them. In Kairo's Settings, Your commands, choose "Opens a file,
    folder or app". *Expect:* "Choose a file or app…" and "Choose a folder…" open the system's
    dialog and fill the box; cancelling changes nothing; a link or text command shows neither. With
    two computers combined: make a link and a text on one. *Expect:* both appear on the other
    within a minute or two, a folder command made on one never does, and a folder command of the
    same name on the other is kept. Remove the link. *Expect:* it goes from both.
20. **The Raycast-style tools (1.32.0).** Open a text editor, then the palette.
    - *Snapping.* Type `left half`, Enter. *Expect:* the editor fills the left half of its screen
      (on Windows, with no gap from the invisible border). Try `right half`, `maximize`, `center`
      and, with two screens, `next display` twice. Then `restore`. *Expect:* it's back where it
      started. On a Mac without Accessibility access, *expect* the palette to say it's needed; on
      Wayland, that Wayland doesn't allow it.
    - *Layouts.* Arrange three windows, type `save layout test`, Enter. *Expect:* a notification
      "Layout saved". Move them, type `layout test`. *Expect:* they go back. In Kairo's Settings,
      Window layouts, give it the focus label `essay`, then start `focus 25 essay`. *Expect:* the
      windows go back as the session starts (end it at once).
    - *Paste.* Copy two pieces of text in different apps, type `clip`. *Expect:* each row says
      "from <app>"; Enter pastes into the editor. Ctrl+Enter on one pins it; it moves up as
      "Pinned" and stays after Kairo restarts; "Clear clipboard history" leaves it. On Wayland,
      *expect* a notification "Copied: Press Ctrl+V to paste it." instead of a paste.
    - *Commands.* Add a link `jira` = `example.com/browse/{query}`, a text `stamp` =
      `Seen {date} {time}`, and "Runs a palette command" `vs` = `visual studio code` (or any app).
      Type `jira KAI 7`. *Expect:* it opens example.com/browse/KAI%207. `stamp` pastes today's date
      and time; `vs` shows "Runs “<app>”" and opens it.
    - *Emoji.* Type `:fire`, Enter. *Expect:* 🔥 pasted, drawn in colour in the palette. Use 💜 a
      few times; `:heart` then lists it first.
    - *Currency.* Type `20 usd in eur`. *Expect:* first time "Getting today's exchange rates…",
      then (type again) an answer with "Rates from <day> (European Central Bank)". Offline, the
      last rates still answer.
    - *Scripts.* In Settings, Scripts, press Open scripts folder. *Expect:* a folder with
      hello.ps1 (Windows) or hello.sh. Type `say hello Sam`. *Expect:* a notification "Hello,
      Sam!". Add a script that sleeps 70 s. *Expect:* after a minute, "…didn't work: It ran for over
      a minute". A script whose interpreter is missing says which program wasn't found.
21. **What you usually do now (1.33.0).** After three or four weeks of tracking, open the palette
    with nothing typed at a time you have a routine (the start of the working day). *Expect:* a
    "Usually now" section of up to three rows, each saying "3 of the last 4 <weekday>s, around
    <time>" or "Every <weekday> lately"; a focus session you start then takes the place of "Start a
    25-minute focus session" and Enter starts it with its label. An app you have open right now
    isn't among them. A site row opens the site. Turn off Palette suggestions in Kairo's settings.
    *Expect:* the section is gone.
22. **Joining a meeting (1.34.0).** Add a calendar event starting in five minutes with a Zoom,
    Google Meet or Teams link in its description (or Google's own "Join with Google Meet"), and
    wait for the next calendar read (up to half an hour, or reopen Kairo). Open the palette with
    nothing typed. *Expect:* "Join “<title>”" first, "Starts in N min · Google Meet"; Enter opens
    the call. Type `join` an hour before. *Expect:* the same row, saying when it starts. An event
    with no call link says "“<title>” has no video link". Ten minutes into the meeting the empty
    palette no longer offers it, but `join` still does.
23. **Keys for your commands (1.35.0).** In Kairo's settings, Your commands, make an alias `vs`
    for "visual studio code" (or any app) and press its Set keys, then Ctrl+Alt+V. *Expect:*
    "Saved. Ctrl+Alt+V runs vs from anywhere." With the palette closed and another app in front,
    press Ctrl+Alt+V. *Expect:* the app opens, the palette never shows. Try the palette's own
    shortcut as a command's keys. *Expect:* "… opens the command palette." and the old keys kept.
    Rename the command, then press its keys. *Expect:* it still runs. Remove it. *Expect:* the
    keys do nothing. On GNOME or Plasma on Wayland, the keys show among the desktop's own
    shortcuts as "Kairo: vs" (GNOME) or "Run vs" (Plasma) and work the same.
24. **Keywords typed anywhere (1.35.0).** Give a text command "Best,{date}" the keyword `;sig`. On
    a Mac, allow Kairo under Input Monitoring (and Accessibility) when asked, then reopen Kairo.
    In a text editor, type `hello ;sig`. *Expect:* `;sig` is replaced with "Best,2026-…", and
    what was on the clipboard before is there again a moment later, with nothing new in the
    palette's clipboard history. Type `;si`, click elsewhere in the text, then `g`. *Expect:*
    nothing happens. Type `;six`, Backspace, `g`. *Expect:* it expands. A password field on a
    Mac never expands. On Wayland the keyword box is off and says why.
25. **Windows in thirds and quarters (1.35.0).** From a window, open the palette and type `left
    third`, `center third`, `right two thirds`, `top left`, `bottom right`. *Expect:* each moves the
    window there on the display it's on, and the thirds meet with no gap. `restore` puts it back.
26. **Time zones (1.35.0).** Type `time in tokyo`. *Expect:* "<time> in Tokyo" under Calculator,
    "JST · <day>, N hours ahead of you"; Enter copies the time. Type `3pm pst in london`.
    *Expect:* "11:00 pm in London" (in winter). `5 km in mi` still converts.
27. **The computer's own settings (1.35.0).** Type `volume up` and press Enter twice. *Expect:*
    the volume rises each time and the palette stays. `mute` mutes and again unmutes, `volume 30`
    sets it (Windows shows its own volume flyout). `dark mode` turns the whole system dark (a Mac
    asks once to let Kairo control System Events), `light mode` back. `empty trash` asks
    "Confirm: empty the trash" first, then empties it.
28. **Colours (1.35.0).** Type `#f80`. *Expect:* three rows under Color with an orange swatch:
    "#FF8800", "rgb(255, 136, 0)", "hsl(32, 100%, 50%)"; Enter copies the one chosen. Type `pick
    color` and press Enter. *Expect:* on a Mac the system's magnifier; on Linux the desktop's
    picker; on Windows a notification saying to click. Pick a pixel. *Expect:* "Copied #……"
    with its RGB and HSL, and the hex on the clipboard. On Windows the click doesn't reach the app
    under it; Esc or a right-click leaves without picking.
29. **Bookmarks (1.35.0).** Bookmark a page in Chrome, Edge or Brave and another in Firefox
    (Firefox open). Type part of each one's name, then part of its address. *Expect:* each under
    Bookmarks, "<site> · <browser>"; Enter opens it, Ctrl+Enter copies the link. An app with the
    same name comes first. Add a bookmark and open the palette again. *Expect:* it's there.
30. **When nothing matches (1.35.0).** In Kairo's settings, Command palette, under "When nothing
    matches, offer", tick DuckDuckGo and a link command with `{query}`, and untick Google. Type
    nonsense in the palette. *Expect:* "Search DuckDuckGo for “…”" then the link command's row,
    in the order ticked; Enter opens each with the words filled in. Untick them all. *Expect:*
    nothing is offered.
23. **Remind me (1.35.0).** Type `remind me in 2m to stretch`. *Expect:* "Remind me: stretch",
    "In 2 min, at <time> · added to Ledger as a task"; Enter closes the palette and Ledger shows the
    task due today. Within a minute of the time, *expect* a notification "Reminder: stretch". Try
    `remind me at 9 to x` in the morning and in the evening (*expect* the next 9 o'clock to come),
    `remind me tomorrow to x` (*expect* 09:00 tomorrow) and `remind me to x` (*expect* "Say when…").
24. **Agenda, calculator history, recent files and copied images (1.36.0).** With two meetings
    left today, type `agenda`. *Expect:* both, with their times and call service; Enter on one
    with a link opens the call, Ctrl+Enter shows the day. Work out `5 km in mi` and press Enter,
    then type `= `. *Expect:* "3.10686 mi" under Lately. Open a document, then type `recent`.
    *Expect:* it first, "just now"; `recent <part of its name>` narrows the list; Enter opens it.
    On Windows or a Mac, take a screenshot to the clipboard (Win+Shift+S or Cmd+Ctrl+Shift+4),
    type `clip`. *Expect:* "Image, <w> × <h>", from the app; Enter pastes it into a document.
25. **What you can type (1.37.0).** Type `?`. *Expect:* "What you can type", about twenty rows,
    each "Try “…”"; Enter on one types its example into the box and shows what it would do, without
    doing it. Check a few times in the palette's rows: with your system in a 12-hour region
    (English, United States), `remind me in 20m to x` says "at 3:05 PM"; in a 24-hour one, "15:05".
    In Kairo's settings, Palette and ring, *expect* Remember what I copy, Your commands and Scripts
    each to show one line and a fold ("What it keeps", "What they can do", "How to write one").
26. **Move your setup (1.38.3).** In Kairo's settings, Move your setup, press Save to a file and
    keep the default name. *Expect:* "Saved Kairo setup <date>.json". On a second computer (or after
    removing one command and one layout here), press Add from a file and choose it. *Expect:* a
    dialog counting what it would add, with a warning about scripts when there are any; Add then
    says "Added …", and Your commands, Window layouts and Scripts show the new ones at once.
    Adding the same file again says "Nothing new in that file". *Expect* no keys on added commands,
    and a script that was already there left as it was.
27. **Developer tools (1.38.4).** In the palette type `uuid`. *Expect:* a new random ID that changes
    with each key; Enter copies it and Ctrl+Enter pastes it into the window you were in. Type
    `base64 hello` (*expect* `aGVsbG8=`), `base64 decode aGVsbG8=` (*expect* `hello`), `hash abc`
    (*expect* a SHA-256 row and a SHA-512 row) and `lorem 2` (*expect* two paragraphs, the first
    starting "Lorem ipsum"). Copy `{"b":1,"a":[1,2]}` then type `json`. *Expect:* it made readable,
    "of what you copied", keys in the same order; `json min` puts it back on one line, and
    `json {oops` says "That isn't valid JSON". With the clipboard history off, `json` alone says to
    type some text or turn the history on.
28. **First-run walkthrough (1.38.5).** On a clean install, or after deleting Kairo's data folder,
    open Kairo. *Expect:* a full-page "Welcome to Kairo" over Chrono, four screens (Kairo, the
    palette, Chrono, Ledger and focus), Next and Back, Skip on all but the last, and Start on the
    last. The palette screen shows this computer's real keys (Option on a Mac) and Try it opens the
    palette. Esc skips; the arrow keys move between screens. Close it and restart Kairo. *Expect:*
    it doesn't come back. In Chrono's settings, This window, Show the walkthrough again brings it
    back. An existing install with recorded time never shows it after updating.

## Ledger: a project's week and what fits in it

On Windows, a Mac and Linux. In Chrono, have a project called `Kairo` with some time this week and
a weekly target a few hours above it. In Ledger, put in it three open tasks with estimates, one of
them far larger than the time left, and one with none. No focus session involved.

1. **What fits.** In Ledger's Tasks press the `Kairo` chip. *Expect:* "Kairo · 4 open · 6h of 10h
   this week · 4h left" (your figures), then "Fits in 4h: …" with each task's time still "to go",
   "Doesn't fit: …" and "1 with no estimate". The time matches the project's on Chrono's Week,
   give or take a minute.
2. **It follows the list.** Change an estimate, tick a task off, then delete one and press Undo.
   *Expect:* the lines change each time. Add a tag to one task and press that tag's chip too.
   *Expect:* the lists name only it; the time stays the same.
3. **Other states.** In Chrono set the target below the time tracked, then to No weekly target,
   coming back to Ledger each time (allow ten seconds). *Expect:* "… · target met" with no lines
   under it, then "… · 6h this week".
4. **Elsewhere.** Go to Calendar, Plan and back to Tasks. *Expect:* the lines show only on Tasks,
   and are right on return. Press Show all. *Expect:* the usual date line, nothing under it.
5. **Narrow window and keyboard.** Make the window narrow, with a long task name in the list.
   *Expect:* the lines wrap, nothing is cut off or scrolls sideways, in both themes. Reach the
   chips with Tab and press Space. *Expect:* the same lines as with the pointer.
6. **Two computers combined.** Track time in the project on the other one. *Expect:* it counts
   here once synced. A task's time to go does not: focus time stays on the computer it was
   spent on, so a task worked on elsewhere can be listed as needing more than it does.

## Notes: formatting as you type

On Windows, a Mac and Linux, with a build of this version. No focus session involved. A note to try
it with: headings `#` to `######`, **bold**, *italic*, `~~struck~~`, `==highlight==`, inline
code, a code block, a quote, `---`, a bullet, a numbered and a task list (one ticked), a small
table, a table wider than the note, a long web address.

1. **A press selects nothing by itself.** In a note, put the cursor on one line, then click a
   word on another line that has bold text or a link, moving the mouse a little before letting go.
   Do it again with the editor not focused. *Expect:* nothing shifts while the button is down; the
   marks appear on release, and no text is selected beyond what you dragged over. Drag across
   several lines, and let go outside the window: their marks appear and later clicks behave.
   Then double-click a word on a line with bold text or a link, and press Ctrl+B (Cmd+B on a Mac).
   *Expect:* the word you double-clicked is the one selected and bolded, not a neighbour; the marks
   appear about half a second after you stop clicking, or at once when you press a key.
2. **As you type.** Type the note above in Ledger. *Expect:* each draws as you finish it; marks
   show on the cursor's line and hide when it leaves; no letter or cursor drifts. Nothing in it
   opens a web page. Ctrl+Z (⌘Z) undoes typing step by step.
3. **Select, copy, paste.** Drag over several lines, double-click a word, Ctrl+A (⌘A), then copy
   into another app, and paste back. *Expect:* a visible selection, the plain Markdown copied.
4. **Boxes.** Click a box, and press Ctrl+Enter (⌘+Enter) on a task's line. *Expect:* it ticks and
   unticks, the cursor stays put, Ctrl+Z undoes it.
5. **Tables.** Arrow down into a table, and click one. *Expect:* its Markdown, without the text
   under it moving; leaving it draws the table again. The wide one scrolls sideways inside the
   note, with a mouse, a touchpad and (Windows, Linux) Shift and the wheel.
6. **Input method.** With a Japanese, Chinese or Korean input method (and on a Mac the accent menu,
   on Linux a dead key), type in a heading, in a bold word, on a task line and in an empty note.
   *Expect:* the composing text shows in place, nothing doubles or jumps, Enter that accepts a
   word doesn't start a list item.
7. **Screen reader.** Narrator (Windows), VoiceOver (Mac), Orca (Linux). Tab into the note, read
   it line by line, tick a box, Tab out. *Expect:* "Note: <title>", an editable text; the text is
   read as typed or drawn; boxes are named by their line; Tab leaves the editor.
8. **Papers, both themes.** In the dark and the light theme, choose Lined, Blank, Dotted and Grid
   in turn. *Expect:* each rule, dot or square sits under its line of text, also after headings
   and between lines of a wrapped paragraph; no rule crosses a heading's letters; the margin rule
   on all but Blank; headings, links, highlight, code, quote, done items and the empty note's
   prompt all easy to read; an amber ring round the note while you type.
9. **Pop-out.** Open the same note in its own window and repeat 2, 4 and 8 there. *Expect:* the
   same, a size smaller; at its smallest size nothing scrolls sideways but a wide table.
10. **Narrow window.** Make Ledger as narrow as it goes (720 wide). *Expect:* long words and web
    addresses wrap, the window never scrolls sideways, the note scrolls inside its own height.
11. **A long note.** Paste about 100,000 characters of the note above, then type and hold an arrow
    key in the middle, and scroll from end to end. *Expect:* no lag you can see, everything drawn
    as it scrolls into view, no jumping; past the limit, "This note is at its limit.".
12. **Memory.** Quit Kairo, start it, wait a minute and note Kairo's memory (Task Manager, Activity
    Monitor or System Monitor, the web view's processes included). Open Ledger on Notes with the
    long note, pop a note out, wait a minute, note it again; close both, wait a minute, once more.
    Do the same with the release before this one. *Expect:* write all six figures down; closed,
    Kairo is back near where it began and no heavier than before.

## Notes: pictures

Needs a build to try on each system (Windows, Mac, Linux): note the system, and run it in Ledger's
Notes and in a note's own window.

1. **Paste a screenshot.** Take one (Win+Shift+S, Cmd+Ctrl+Shift+4, or the system's tool), click in
   a note in the middle of a line and paste. *Expect:* a line of its own at the cursor, the picture
   drawn there, as wide as the text at most and never larger than it is; the cursor below it.
   On Linux this is the paste with nothing but a picture on the clipboard.
2. **Copy from a browser.** Right-click a picture on a web page, copy the image, paste. *Expect:*
   the same. Then copy a stretch of text with a picture in it and paste. *Expect:* the text only,
   no picture.
3. **Drop.** Drag a PNG, a JPEG, a GIF and a WebP from a file window onto the note, one at a time
   and then two together. *Expect:* each lands as a line at the cursor, together ones in order;
   dragging text over the note still moves text; an SVG or a text file says "That isn't a PNG,
   JPEG, GIF or WebP picture." under the note.
4. **Choose.** Press the picture button above the note (Add a picture), pick two pictures.
   *Expect:* the system's file chooser lists the four kinds; both go in, in order; the keyboard is
   back in the note afterwards.
5. **A large photo.** Add a photo of several megabytes. *Expect:* it goes in within a moment, looks
   sharp at the note's width, and its note never gets slower; transparency in a PNG becomes white.
6. **Click and type.** Click a picture. *Expect:* its line shows as text with the cursor at the
   start; arrow away and it is drawn again. Delete the line and undo it.
7. **Screen reader.** Tab into a note with a picture. *Expect:* it reads the picture's name.
8. **Both windows.** Add one in Ledger and look at the same note in its own window, and the other
   way round. *Expect:* it appears in the other after the next save.
9. **Backup and restore.** Make a backup, delete the picture's line and restore. *Expect:* the
   note and its picture are back.
10. **Two computers, a picture.** Link two computers (a code, or a synced folder), add a picture to
    a note on the first and wait for a round (up to five minutes, or restart sync by linking
    again). *Expect:* the note and its picture appear on the second, drawn like the first, and a
    picture a note there doesn't use is never fetched.
11. **One copy.** Add the same picture to a note on each computer before they meet. *Expect:* after
    two rounds only one computer's folder (`Kairo computers/<id>/picture-…`) still holds the file;
    both notes still show it.
12. **The uploader leaves.** On the first computer choose Stop combining, then wait a round on the
    second. *Expect:* the picture still shows on the second, and a third computer linked now gets
    it from the second.
13. **Taking a picture out.** Delete the line from every note that shows it, and look 30 days later
    (or change the clock). *Expect:* the picture and its file in the folder are gone, and it does
    not come back from the other computer.
14. **A full relay.** Over the relay, add pictures until about 35 MB are up. *Expect:* the next
    one stays on its computer, its note says "On this computer only: the relay's room for pictures
    is full.", the text and time of every computer keep syncing, and it goes up once room returns.
15. **An older Kairo.** Run the release before this one on a third computer in the same group.
    *Expect:* it shows the picture line as text, tracks and syncs time and notes as usual, and the
    `picture-…` files are still in the folder afterwards.

## Notes: style

Needs a build to try on each system (Windows, Mac, Linux): note the system, and run it in Ledger's
Notes and in a note's own window, in both themes.

1. **The Style button.** Open a note. *Expect:* beside Paper a button, Style (Aa Style in Ledger,
   Aa in the small window), that opens a small panel of Font, Text size and Paper colour; Esc, or a
   click anywhere else, closes it, and Esc leaves the keyboard on the button.
2. **Fonts.** Choose Sans, then Serif, then Mono. *Expect:* the whole note changes at once (Instrument
   Sans, Fraunces, Geist Mono), the ruling still under the words, headings still twice a line
   tall, no overlap, a click or the cursor landing on the right line, and the scroll bar right
   for a long note.
3. **Sizes.** Choose Small, then Large. *Expect:* Ledger's text 12 and 15 px (13 for Medium), the
   small window's 11 and 14 (12 for Medium); the ruling, dots and grid follow, and a picture is
   still as wide as the text at most. A note that was never styled looks as it did before.
4. **Colours.** Choose Cream, Sage, Sky and Rose in turn, on each paper (lined, blank, dotted,
   grid), in the light and dark themes and a few grounds. *Expect:* the sheet is tinted and
   everything on it reads: text, the faint prompt in an empty note, links, ==highlight==, `code`,
   a quote, a done task, the box's edge and the focus ring.
5. **Narrow.** Drag the small window to its narrowest. *Expect:* Paper and Style on a second row at
   the narrowest, the panel inside the window and never cut off, and nothing scrolling sideways.
   At 720 px wide Ledger's note bar still holds everything, wrapping rather than overflowing.
6. **Keyboard and a screen reader.** Tab to Style, open it with Enter or Space, move through the
   three with the arrows and Tab, choose with Enter. *Expect:* each is announced with its name and
   choice ("Font, Sans"), the choice is made at once, and Esc closes the panel.
7. **Both windows.** Style a note in Ledger and look at it in its own window, and the other way
   round. *Expect:* it follows within a moment, without moving what is typed.
8. **Two computers.** Link two computers and style a note on the first. *Expect:* after a round the
   second shows the same font, size and colour, and the note is not moved up the list.
9. **An older Kairo.** Edit that note's text on a computer running the release before this one.
   *Expect:* the text arrives, and this computer keeps the style it chose.
10. **Backup and restore.** Make a backup, change the style and restore. *Expect:* the style from
    the backup, and an older backup restores with the usual style.
