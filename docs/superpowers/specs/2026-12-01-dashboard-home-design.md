# Home shows the day, and lets you start it

A short design. The owner found Home empty, saw mockups, chose direction A (plan and start) with
B's small dial, and chose the whole mockup, Join and Start included. Calls made after that are
marked **(my call)**.

Mockup, with made-up data: https://claude.ai/artifact/5iaGJGDJoD4gsuYwGenxNa ("Chosen" tab).

## Intent

Opening the dashboard should show what the day holds and let you start on it: what fits before the
next meeting, one press to focus, join or run a mode, and a glance at how the day has gone.

## What Home holds, top to bottom

1. **Title and dial.** The title as today ("Three things left today.") with the date and time under
   it **(my call: keep today's wording, not the mockup's "and they fit")**. Beside it Chrono's dial,
   small: today's productive, neutral and distracting shares, the productive share inside, the time
   on screen next to it. Pressing it opens Chrono. While tracking is paused it says "Paused" with
   **Resume**; with nothing tracked, "Nothing tracked yet today" **(my call)**.
2. **The focus strip**, as today, while a session runs.
3. **Apps:** Chrono, Ledger, Command palette and App ring, each with its drawing from `logos.ts`,
   the last two with their real keys. This replaces the chips and the line of hints.
4. **The timeline** (left). From the start of the current hour, or of the working day if later, to
   the end of the working day set in Ledger. A meeting before or after those hours stretches the
   timeline to reach it, so it can be joined (added after 1.39.0); tasks are still fitted only inside
   the working day, and the after-hours view waits for the last meeting. It shows the time gone as hatched, a line for now,
   meetings (with **Join** where there is a call link), tasks already placed at their reminder time,
   and suggested places for today's and overdue tasks that have an estimate, drawn dashed. Each task
   has a tick, opens in Ledger by its name, and has **Focus**. A suggestion sets nothing.
5. **Beside it:**
   - **Start with:** the earliest task on the timeline, and one button to focus on it.
   - **No time yet:** due or overdue tasks with no estimate, or too long for any gap, with the same
     controls **(my call)**. Up to five, then "N more in Ledger".
   - **Modes:** each focus mode with what it does and **Start**.
   - **Left today:** free and planned time, the next reminder, and **Plan the day**.

## Other days

- **Nothing due:** tasks that aren't due but have an estimate fill the gaps, each saying "tomorrow",
  its day or "no date", under "Nothing is due" with **Add a task**.
- **After the working day (my call):** in place of the timeline, a larger dial with the three times
  and what was done today. The apps, modes and any task still due stay.
- **No calendar:** the timeline simply has no meetings. **No modes:** the Modes part is left out.
- **A part that can't be read** is left out or keeps what it showed; the rest still draws.

## Calls made

- All-day events are ignored, as in Ledger's Plan view. Meetings that overlap share one block
  naming both, each with its own Join.
- A short block keeps a readable minimum height.
- The window scrolls for the late afternoon. One column below 860px; the page grows to 1040px.
- Home still refreshes every 30 seconds while shown. It redraws only what changed and never moves
  keyboard focus or scroll; focus stays on the same control after a redraw.
- The timeline reads as a list in time order to a screen reader, and every control works from the
  keyboard.
- Start with strict mode on and a session running is refused, and Home says why, as the palette
  does. Focus buttons step back while a session runs, as today.
- `DESIGN.md`'s note that Home leads with plain rows and shows no drawings is rewritten to match.

## Approaches

- **1. The whole mockup (picked).** Needs two new commands in the app.
- **2. Without Join and Start.** Page only and quicker, but meetings and modes only half help.
- Ruled out: showing Ledger's Plan view inside Home, which has no timeline, dial or modes.

## Building it

- Reused: `ledger-free.ts` (gaps and fitting), `logos.ts` (`dialSvg`, drawings),
  `get_day_totals` (neutral is active less productive and distracting; no full day summary),
  Ledger's working hours, `get_focus_modes`.
- New: `get_calendar_events` also says whether each meeting can be joined; a command that joins one
  by its start and title, so the page never handles the address; a command that runs a focus mode
  through the same path as the palette's `RunMode`, apps and window layout included.
- The timeline goes in a file of its own (`src/home-day.ts`) rather than growing `dashboard.ts`.
- No new dependency. Windows, macOS and Linux. The Settings tab doesn't change.

## Not in this

Dragging blocks, placing a task from Home (Ledger's **Put at** does that), other days, choosing
which parts show, recent notes.

## What to test

Unit tests for what goes on the timeline and beside it (fits, placed, overlapping meetings, nothing
due, after hours), the page drawing and its focus keeping with the real dropdowns, and the two new
commands up to the point of opening anything. No test opens a link, starts a session in a running
copy or moves windows. New steps in `docs/device-checklist.md` for the real window.
