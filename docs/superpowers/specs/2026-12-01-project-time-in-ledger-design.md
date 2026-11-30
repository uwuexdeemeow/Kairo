# A project's week in Ledger

The owner asked for this. They have not reviewed the calls one by one, so every call below is
proposed.

## Intent

With the Tasks list narrowed to a project, say what is left of that project's weekly target and
which of its open tasks fit in it: "what remaining tasks I can fit in that time". Chrono already
counts the week and Ledger already has estimates; today the two don't meet.

## What it does

- With a weekly target, the line under "Tasks" reads
  "Kairo · 5 open · 6h of 10h this week · 4h left".
- Under it, "Fits in 4h: Fix ring labels ~1h to go, Write docs ~2h to go", then
  "Doesn't fit: Password safe design ~8h to go", then how many open tasks have no estimate
  ("2 with no estimate").
- Target reached: "Kairo · 5 open · 11h of 10h this week · target met", and no lists.
- No target: "Kairo · 5 open · 6h this week", and no lists.
- No Chrono project of that name, or the read fails: the line is as it was before.

## Calls made (all proposed)

The week and the time:

- The week is Monday to Sunday, so far, from every computer, counted as the weekly project target
  is in Chrono (`projects::totals` over the same bounds), whatever computers the sidebar shows.
- A task's project is matched to Chrono's by name, ignoring case. Of two projects whose names
  differ only in case, the first in Chrono's list is read.
- Time is in whole minutes. Time tracked is rounded down, so "target met" appears only once the
  target is reached, and what is left is never "0m". It can read a minute under Chrono's figure.
- The "focused" part leaves the line when the week shows, so tracked time and focus time can't be
  confused. It stays when there is nothing to show about the week, and for a tag alone.

The lists:

- A task needs its estimate less the focus time spent on it, rounded up to a minute. One whose
  focus time has reached its estimate takes no time and is in neither list.
- Open tasks are taken in the order Ledger lists them, each that still fits in what is left. A
  later, smaller task can fit after a larger one didn't.
- Each shows the time it still needs, written "~1h".
- Each list names three tasks, then "and N more".
- With nothing that fits there is no "Fits in" line, and the same for "Doesn't fit".
- A tag chosen too narrows the lists to the tasks with it; the time stays the whole project's.
- Find a task does not narrow the lists: it is a search, and the count of open tasks beside them
  ignores it too.
- A task waiting on its Undo is left out of the lists and of the count of open tasks.

When it is read:

- When the list is reloaded (which Ledger already does every ten seconds while it shows), when the
  filter changes, and on coming back to Tasks. No new timer.
- The week last read stays up while the next read is under way. An answer older than one already
  taken is dropped.
- Coming back to Tasks shows the narrowed line again, not the whole list's.
- Screen readers read the lines in place; they are not announced as they change.

## Constraints

No new dependency, no thread, nothing stored. One read command, asked only while Tasks shows and a
project is chosen. Windows, macOS and Linux.

## Not in this

Other views. Picking a different set of tasks to fill the time better. Starting or planning the
tasks from these lines. Task focus time from other computers: Ledger keeps focus time on the
computer it was spent on, so a task worked on elsewhere shows more still needed here.

## Where, and what to test

`goals.rs` (the week's time and target for a named project), `commands.rs`, `lib.rs`, `src/api.ts`,
a new `src/ledger-week.ts`, `ledger-labels.ts` (the line), `ledger.ts`, `ledger.html`,
`src/styles.css`, `docs/device-checklist.md`.

Unit tests for the read (week bounds, every computer, name in any case, no project), for what fits,
for the lines in each state, and for reads that answer out of order or fail.
