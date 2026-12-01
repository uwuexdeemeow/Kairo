use std::collections::HashMap;
use std::sync::atomic::Ordering;

use chrono::{Datelike, Local, NaiveDate, TimeZone};
use rusqlite::params;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::analysis::{self, day_bounds, Category, DaySummary, Patterns};
use crate::privacy::{self, Mode};
use crate::{appearance, away, backup, blocking, calendar, browser, classify, custom_commands, db, demo, pause_schedule, evening, focus, focus_modes, goals, lists, notes, nudge, palette, platform, projects, recap, reminders, schedule, startup, sync, tasks, updater, AppState, Navigation};

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// A `YYYY-MM-DD` local date from the UI, defaulting to today.
fn parse_day(date: Option<String>) -> CmdResult<NaiveDate> {
    match date {
        Some(d) => NaiveDate::parse_from_str(&d, "%Y-%m-%d").map_err(err),
        None => Ok(Local::now().date_naive()),
    }
}

/// One local day's summary; `date` is `YYYY-MM-DD` and defaults to today.
#[tauri::command]
pub fn get_day(state: State<AppState>, date: Option<String>) -> CmdResult<DaySummary> {
    let (from, to) = day_bounds(parse_day(date)?).ok_or("that date has no local midnight")?;
    let conn = state.db.lock().map_err(err)?;
    let rows = analysis::load_rows_of(&conn, from, to.min(now_ms()), &sync::shown(&conn)?).map_err(err)?;
    let mut day = analysis::day_summary(&rows);
    day.meeting_ms = calendar::meeting_ms(&conn, from, to.min(now_ms())).map_err(err)?;
    Ok(day)
}

/// Deletes the meetings already stored for days gone by ("Forget past meetings"); returns how many.
#[tauri::command]
pub fn forget_past_meetings(state: State<AppState>) -> CmdResult<usize> {
    let conn = state.db.lock().map_err(err)?;
    calendar::forget_past(&conn, now_ms()).map_err(err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DayTotal {
    date: String,
    active_ms: i64,
    productive_ms: i64,
    distracting_ms: i64,
}

/// Time tracked on each local day from `from` to `to` (inclusive, at most 62 days), for the calendar.
#[tauri::command]
pub fn get_day_totals(state: State<AppState>, from: String, to: String) -> CmdResult<Vec<DayTotal>> {
    let (from, to) = (parse_day(Some(from))?, parse_day(Some(to))?);
    let conn = state.db.lock().map_err(err)?;
    let now = now_ms();
    let shown = sync::shown(&conn)?;
    let mut out = Vec::new();
    for date in from.iter_days().take_while(|d| *d <= to).take(62) {
        let Some((start, end)) = day_bounds(date) else { continue };
        if start > now {
            break;
        }
        let rows = analysis::load_rows_of(&conn, start, end.min(now), &shown).map_err(err)?;
        let active = rows.iter().filter(|r| !r.idle);
        let (active_ms, productive_ms, distracting_ms) = active.fold((0, 0, 0), |(a, p, d), r| {
            let of = |c: Category| if r.category == c { r.dur() } else { 0 };
            (a + r.dur(), p + of(Category::Productive), d + of(Category::Distracting))
        });
        if active_ms > 0 {
            out.push(DayTotal { date: date.to_string(), active_ms, productive_ms, distracting_ms });
        }
    }
    Ok(out)
}

/// Whether the first-run walkthrough is to be shown.
#[tauri::command]
pub fn walkthrough_due(state: State<AppState>) -> CmdResult<bool> {
    let conn = state.db.lock().map_err(err)?;
    crate::walkthrough::due(&conn).map_err(err)
}

/// The walkthrough was finished or skipped; it isn't shown again unless asked for.
#[tauri::command]
pub fn finish_walkthrough(state: State<AppState>) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    crate::walkthrough::finish(&conn).map_err(err)
}

/// The local date of the earliest recorded session, so the day picker knows where history starts.
#[tauri::command]
pub fn get_first_day(state: State<AppState>) -> CmdResult<Option<String>> {
    let conn = state.db.lock().map_err(err)?;
    let first: Option<i64> = conn.query_row("SELECT MIN(start_ms) FROM sessions", [], |r| r.get(0)).map_err(err)?;
    Ok(first
        .and_then(|ms| Local.timestamp_millis_opt(ms).single())
        .map(|t| t.date_naive().to_string()))
}

/// Where "the last `days` days" start: the midnight `days - 1` days before today, so they're that
/// many calendar days with today, not a day more (`days` times 24 hours back reaches into one).
fn patterns_from(today: NaiveDate, days: u32, now: i64) -> i64 {
    let first = today - chrono::Duration::days(i64::from(days.max(1)) - 1);
    day_bounds(first).map_or(now - i64::from(days) * DAY_MS, |(from, _)| from)
}

#[tauri::command]
pub fn get_patterns(state: State<AppState>, days: u32) -> CmdResult<Patterns> {
    let conn = state.db.lock().map_err(err)?;
    let now = now_ms();
    let from = patterns_from(Local::now().date_naive(), days, now);
    let rows = analysis::load_rows_of(&conn, from, now, &sync::shown(&conn)?).map_err(err)?;
    let blocks = focus::blocks(&conn, from, now, now).map_err(err)?;
    let focused_ms = blocks.iter().map(focus::Block::ms).sum();
    let meetings = calendar::merged(&conn, from, now).map_err(err)?;
    Ok(analysis::patterns(&rows).with_focus(blocks.len(), focused_ms, focus::insights(&blocks, now)).with_meetings(&meetings))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryEntry {
    key: String,
    label: String,
    kind: &'static str,
    category: Category,
    privacy: Mode,
    /// Daily limit in minutes; 0 means none.
    limit_min: u32,
    /// Whether passing the limit blocks it for the rest of the day.
    limit_hard: bool,
    /// Whether focus sessions block it.
    focus: blocking::Rule,
    ms: i64,
}

/// Every app and site seen in the last 30 days, with its current category and recording rule,
/// plus anything the user stopped recording, so it can be turned back on.
#[tauri::command]
pub fn get_categories(state: State<AppState>) -> CmdResult<Vec<CategoryEntry>> {
    let conn = state.db.lock().map_err(err)?;
    let cats = analysis::category_map(&conn).map_err(err)?;
    let rules = privacy::load(&conn).map_err(err)?;
    let limits: HashMap<String, u32> = goals::load(&conn).map_err(err)?.limits.into_iter().collect();
    let hard = goals::hard_limits(&conn).map_err(err)?;
    let focus_rules = blocking::rules(&conn).map_err(err)?;
    let focus_rule = |key: &str| focus_rules.get(key).copied().unwrap_or(blocking::Rule::Auto);
    let since = now_ms() - 30 * DAY_MS;

    let mut out = Vec::new();
    let mut collect = |sql: &str, kind: &'static str| -> rusqlite::Result<()> {
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![since], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))
        })?;
        for row in rows {
            let (id, label, ms) = row?;
            let key = format!("{kind}:{id}");
            let category = cats.get(&key).copied().unwrap_or(Category::Neutral);
            let privacy = rules.get(&key).copied().unwrap_or(Mode::Track);
            let limit_min = limits.get(&key).copied().unwrap_or(0);
            let focus = focus_rule(&key);
            let limit_hard = hard.contains(&key);
            out.push(CategoryEntry { key, label, kind, category, privacy, limit_min, limit_hard, focus, ms });
        }
        Ok(())
    };
    collect(
        "SELECT exe, MAX(app), SUM(end_ms - start_ms) FROM sessions
         WHERE idle = 0 AND exe != '' AND start_ms >= ?1 GROUP BY exe",
        "app",
    )
    .map_err(err)?;
    collect(
        "SELECT site, site, SUM(end_ms - start_ms) FROM sessions
         WHERE idle = 0 AND site IS NOT NULL AND start_ms >= ?1 GROUP BY site",
        "site",
    )
    .map_err(err)?;

    let mut user_rules = conn.prepare("SELECT key FROM privacy_rules WHERE user_set = 1 AND mode != 'track'").map_err(err)?;
    let keys: Vec<String> = user_rules.query_map([], |r| r.get(0)).map_err(err)?.collect::<Result<_, _>>().map_err(err)?;
    for key in keys {
        if out.iter().any(|e| e.key == key) {
            continue;
        }
        let (kind, label) = match key.split_once(':') {
            Some(("app", exe)) => ("app", classify::display_name(exe, "")),
            Some(("site", site)) => ("site", site.to_string()),
            _ => continue,
        };
        let category = cats.get(&key).copied().unwrap_or(Category::Neutral);
        let privacy = rules.get(&key).copied().unwrap_or(Mode::Track);
        let limit_min = limits.get(&key).copied().unwrap_or(0);
        let focus = focus_rule(&key);
        let limit_hard = hard.contains(&key);
        out.push(CategoryEntry { key, label, kind, category, privacy, limit_min, limit_hard, focus, ms: 0 });
    }

    out.sort_by_key(|e| std::cmp::Reverse(e.ms));
    Ok(out)
}

/// The running focus session, if any.
#[tauri::command]
pub fn get_focus(state: State<AppState>) -> CmdResult<Option<focus::Active>> {
    let conn = state.db.lock().map_err(err)?;
    focus::active(&conn).map_err(err)
}

/// Starts a focus session of `minutes`, ending any that is running; on `task` when given.
#[tauri::command]
pub fn start_focus(state: State<AppState>, minutes: u32, label: Option<String>, task: Option<String>) -> CmdResult<focus::Active> {
    if !(1..=focus::MAX_MINUTES).contains(&minutes) {
        return Err(format!("a focus session runs 1 to {} minutes, not {minutes}", focus::MAX_MINUTES));
    }
    let conn = state.db.lock().map_err(err)?;
    // Starting anew ends the running session, which strict mode only allows after its wait.
    if blocking::strict_now(&conn).map_err(err)? {
        return Err("Strict mode is on: end the current session first.".into());
    }
    focus::start_by_hand(&conn, minutes, label.as_deref(), task.as_deref(), now_ms()).map_err(err)
}

/// Starts a pomodoro cycle: rounds of `minutes` (the saved length without it) with `rest` minutes
/// between, ending any session that is running.
#[tauri::command]
pub fn start_pomodoro(state: State<AppState>, minutes: Option<u32>, rest: Option<u32>, label: Option<String>, task: Option<String>) -> CmdResult<()> {
    if minutes.is_some_and(|m| !(1..=focus::MAX_MINUTES).contains(&m)) {
        return Err(format!("a round runs 1 to {} minutes", focus::MAX_MINUTES));
    }
    let conn = state.db.lock().map_err(err)?;
    if blocking::strict_now(&conn).map_err(err)? {
        return Err("Strict mode is on: end the current session first.".into());
    }
    crate::pomodoro::start(&conn, minutes, rest, label.as_deref(), task.as_deref(), now_ms()).map(|_| ()).map_err(err)
}

/// Ends the break and starts the next round now.
#[tauri::command]
pub fn skip_pomodoro_break(state: State<AppState>) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    crate::pomodoro::skip_break(&conn, now_ms()).map(|_| ()).map_err(err)
}

#[tauri::command]
pub fn get_pomodoro_lengths(state: State<AppState>) -> CmdResult<crate::pomodoro::Lengths> {
    let conn = state.db.lock().map_err(err)?;
    crate::pomodoro::lengths(&conn).map_err(err)
}

#[tauri::command]
pub fn set_pomodoro_lengths(state: State<AppState>, lengths: crate::pomodoro::Lengths) -> CmdResult<crate::pomodoro::Lengths> {
    let conn = state.db.lock().map_err(err)?;
    crate::pomodoro::set_lengths(&conn, lengths).map_err(err)?;
    crate::pomodoro::lengths(&conn).map_err(err)
}

/// Every change to the task list travels to combined computers, and every open window hears of
/// it; then the page gets the new list.
pub(crate) fn tasks_changed(app: &AppHandle, conn: &rusqlite::Connection) -> CmdResult<Vec<tasks::Task>> {
    sync::record(conn, "tasks:all", &tasks::to_json(conn).map_err(err)?)?;
    let _ = app.emit("kairo:tasks", ());
    tasks::list(conn, now_ms(), &tasks::today()).map_err(err)
}

/// A reminder from the palette (`remind me in 20m to call Leo`): a task due that day with that
/// exact reminder time, which rings like any task's.
pub(crate) fn remind_task(app: &AppHandle, conn: &rusqlite::Connection, what: &str, at_ms: i64) -> CmdResult<()> {
    let task = tasks::add(conn, what, now_ms()).map_err(err)?.ok_or("Say what to be reminded of.")?;
    let day = chrono::Local.timestamp_millis_opt(at_ms).single().map(|t| t.date_naive().format("%Y-%m-%d").to_string());
    tasks::set_plan(conn, &task.id, day.as_deref(), tasks::MEDIUM, Some(at_ms)).map_err(err)?;
    plan_changed(conn, &task.id)?;
    tasks_changed(app, conn).map(|_| ())
}

/// A task's plan travels as its own choice.
fn plan_changed(conn: &rusqlite::Connection, id: &str) -> CmdResult<()> {
    match tasks::plan_json(conn, id).map_err(err)? {
        Some(plan) => sync::record(conn, &format!("taskplan:{id}"), &plan),
        None => Ok(()),
    }
}

/// Ledger's tasks, in its order, each with its focus time and group.
#[tauri::command]
pub fn get_tasks(state: State<AppState>) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    tasks::list(&conn, now_ms(), &tasks::today()).map_err(err)
}

/// A new task's text read for its shortcuts, and what was read, for under the field.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedTask {
    title: String,
    due: Option<String>,
    priority: Option<u8>,
    repeat: Option<String>,
    tags: Vec<String>,
    shown: String,
}

fn quick(text: &str) -> crate::quick_add::Quick {
    crate::quick_add::parse(text, chrono::Local::now().date_naive(), crate::quick_add::day_first())
}

#[tauri::command]
pub fn parse_task(text: String) -> ParsedTask {
    let q = quick(&text);
    let shown = crate::quick_add::describe(&q);
    ParsedTask { title: q.title, due: q.due, priority: q.priority, repeat: q.repeat, tags: q.tags, shown }
}

/// Adds a task from quick-add text: its title, and the day and priority it ends with.
pub(crate) fn add_task_from(app: &AppHandle, conn: &rusqlite::Connection, text: &str) -> CmdResult<Vec<tasks::Task>> {
    add_task_on(app, conn, text, None)
}

/// As `add_task_from`, due on `day` ("2026-11-07") when the text names no day of its own.
pub(crate) fn add_task_on(app: &AppHandle, conn: &rusqlite::Connection, text: &str, day: Option<&str>) -> CmdResult<Vec<tasks::Task>> {
    add_quick(conn, text, day)?;
    tasks_changed(app, conn)
}

/// Adds a task from quick-add text and shares its plan and the rest, without telling the windows
/// (`tasks_changed` does): the task made, or None for text with no title.
pub(crate) fn add_quick(conn: &rusqlite::Connection, text: &str, day: Option<&str>) -> CmdResult<Option<tasks::Task>> {
    let mut q = quick(text);
    if q.due.is_none() {
        q.due = day.filter(|d| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").is_ok()).map(String::from);
    }
    let added = tasks::add(conn, &q.title, now_ms()).map_err(err)?;
    if let Some(t) = &added {
        if q.due.is_some() || q.priority.is_some() {
            tasks::set_plan(conn, &t.id, q.due.as_deref(), q.priority.unwrap_or(tasks::MEDIUM), None).map_err(err)?;
            plan_changed(conn, &t.id)?;
        }
        if q.repeat.is_some() {
            tasks::set_repeat(conn, &t.id, q.repeat.as_deref(), &tasks::today()).map_err(err)?;
        }
        if !q.tags.is_empty() {
            tasks::set_labels(conn, &t.id, &q.tags, None).map_err(err)?;
        }
        if let Some(minutes) = q.estimate {
            tasks::set_estimate(conn, &t.id, Some(minutes)).map_err(err)?;
        }
        if q.when.is_some() {
            tasks::set_remind_when(conn, &t.id, q.when.as_deref()).map_err(err)?;
        }
        if q.repeat.is_some() || !q.tags.is_empty() || q.estimate.is_some() || q.when.is_some() {
            more_changed(conn, &t.id)?;
        }
    }
    Ok(added)
}

#[tauri::command]
pub fn add_task(app: AppHandle, state: State<AppState>, title: String) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    add_task_from(&app, &conn, &title)
}

/// Adds a task from quick-add text, due on `day` ("2026-11-07") unless the text names its own.
#[tauri::command]
pub fn add_task_on_day(app: AppHandle, state: State<AppState>, title: String, day: String) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    add_task_on(&app, &conn, &title, Some(&day))
}

#[tauri::command]
pub fn rename_task(app: AppHandle, state: State<AppState>, id: String, title: String) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    tasks::rename(&conn, &id, &title).map_err(err)?;
    tasks_changed(&app, &conn)
}

#[tauri::command]
pub fn set_task_done(app: AppHandle, state: State<AppState>, id: String, done: bool) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    tick_task(&conn, &id, done)?;
    tasks_changed(&app, &conn)
}

/// Ticks a task off or reopens it, and shares what that made or took away: a repeating task's
/// next one, with its plan, steps and note, or the untouched next one a reopening removes.
pub(crate) fn tick_task(conn: &rusqlite::Connection, id: &str, done: bool) -> CmdResult<()> {
    let ticked = tasks::tick(conn, id, done, now_ms(), chrono::Local::now().date_naive()).map_err(err)?;
    if let Some(new) = ticked.added {
        plan_changed(conn, &new)?;
        more_changed(conn, &new)?;
        if let Some(note) = tasks::note_of(conn, &new).map_err(err)? {
            sync::record(conn, &format!("tasknote:{new}"), &note)?;
        }
    }
    if let Some(old) = ticked.removed {
        for kind in ["taskplan", "taskmore", "tasknote"] {
            sync::drop_choice(conn, &format!("{kind}:{old}"))?;
        }
    }
    Ok(())
}

/// How a task repeats once ticked: "day", "weekday", "week", "month" or "year"; none for never.
/// One made to repeat with no due day is due today.
#[tauri::command]
pub fn set_task_repeat(app: AppHandle, state: State<AppState>, id: String, repeat: Option<String>) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    if !tasks::set_repeat(&conn, &id, repeat.as_deref().filter(|r| !r.is_empty()), &tasks::today()).map_err(err)? {
        return Err("no such task, or it can't repeat that way".into());
    }
    plan_changed(&conn, &id)?;
    more_changed(&conn, &id)?;
    tasks_changed(&app, &conn)
}

#[tauri::command]
pub fn set_task_plan(app: AppHandle, state: State<AppState>, id: String, due: Option<String>, priority: u8, remind: Option<i64>) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    let due = due.filter(|d| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").is_ok());
    tasks::set_plan(&conn, &id, due.as_deref(), priority, remind).map_err(err)?;
    plan_changed(&conn, &id)?;
    tasks_changed(&app, &conn)
}

#[tauri::command]
pub fn remove_task(app: AppHandle, state: State<AppState>, id: String) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    tasks::remove(&conn, &id).map_err(err)?;
    sync::drop_choice(&conn, &format!("taskplan:{id}"))?;
    sync::drop_choice(&conn, &format!("taskmore:{id}"))?;
    tasks_changed(&app, &conn)
}

/// Opens Ledger, on a note or task when `at` says one ("note:<id>", "task:<id>").
#[tauri::command]
pub fn open_ledger(app: AppHandle, at: Option<String>) {
    match at {
        Some(at) => crate::show_ledger_at(&app, &at),
        None => crate::show_ledger(&app),
    }
}

#[tauri::command]
pub fn ledger_settings(state: State<AppState>) -> CmdResult<crate::ledger::Settings> {
    let conn = state.db.lock().map_err(err)?;
    crate::ledger::settings(&conn).map_err(err)
}

// ---------- the app ring ----------

/// The ring's settings: its shortcut, what's on it, and every item that could be.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RingSettings {
    shortcut: String,
    /// What's on it, by key, in order.
    items: Vec<&'static str>,
    /// Every item there is, by key, with its name.
    all: Vec<(&'static str, String)>,
    focus_minutes: u32,
}

fn ring_settings_of(conn: &rusqlite::Connection) -> CmdResult<RingSettings> {
    let minutes = crate::ring::focus_minutes(conn);
    Ok(RingSettings {
        shortcut: crate::ring::shortcut(conn).map_err(err)?,
        items: crate::ring::items(conn).iter().map(|s| s.key()).collect(),
        // Each by the name it's chosen by: Pause tracking, whether or not tracking is paused now.
        all: crate::ring::ALL.iter().map(|s| (s.key(), crate::ring::name(*s, minutes, false))).collect(),
        focus_minutes: minutes,
    })
}

#[tauri::command]
pub fn ring_settings(state: State<AppState>) -> CmdResult<RingSettings> {
    let conn = state.db.lock().map_err(err)?;
    ring_settings_of(&conn)
}

/// Capture's keys: empty while there are none.
#[tauri::command]
pub fn capture_shortcut(state: State<AppState>) -> CmdResult<String> {
    let conn = state.db.lock().map_err(err)?;
    crate::capture::shortcut(&conn).map_err(err)
}

/// Whether a captured line is read as quick-add text.
#[tauri::command]
pub fn capture_quick(state: State<AppState>) -> CmdResult<bool> {
    let conn = state.db.lock().map_err(err)?;
    crate::capture::quick(&conn).map_err(err)
}

#[tauri::command]
pub fn set_capture_quick(state: State<AppState>, on: bool) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    crate::capture::set_quick(&conn, on).map_err(err)
}

/// Sets capture's keys, or with "" takes them away; returns them as they now are.
#[tauri::command]
pub fn set_capture_shortcut(app: AppHandle, state: State<AppState>, shortcut: String) -> CmdResult<String> {
    let conn = state.db.lock().map_err(err)?;
    crate::capture::change_shortcut(&app, &conn, &shortcut)?;
    crate::capture::shortcut(&conn).map_err(err)
}

#[tauri::command]
pub fn set_ring_shortcut(app: AppHandle, state: State<AppState>, shortcut: String) -> CmdResult<RingSettings> {
    let conn = state.db.lock().map_err(err)?;
    crate::ring::change_shortcut(&app, &conn, &shortcut)?;
    ring_settings_of(&conn)
}

/// Arranges the ring: what's on it, by key, in order.
#[tauri::command]
pub fn set_ring_items(state: State<AppState>, items: Vec<String>) -> CmdResult<RingSettings> {
    let conn = state.db.lock().map_err(err)?;
    crate::ring::set_items(&conn, &items)?;
    ring_settings_of(&conn)
}

#[tauri::command]
pub fn set_ring_focus_minutes(state: State<AppState>, minutes: u32) -> CmdResult<RingSettings> {
    let conn = state.db.lock().map_err(err)?;
    crate::ring::set_focus_minutes(&conn, minutes)?;
    ring_settings_of(&conn)
}

#[tauri::command]
pub fn open_ring(app: AppHandle) {
    crate::ring::toggle(&app);
}

/// What the web ring shows as it opens: what's on it, the one it starts on, and each one's name
/// and line.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RingState {
    items: Vec<&'static str>,
    lit: usize,
    names: Vec<String>,
    lines: Vec<String>,
    focus_running: bool,
    /// Tracking is paused: Pause draws as Resume.
    paused: bool,
}

#[tauri::command]
pub fn ring_state(app: AppHandle, state: State<AppState>) -> CmdResult<RingState> {
    let conn = state.db.lock().map_err(err)?;
    let ring = crate::ring::ring(&conn);
    let paused = crate::is_paused(&app);
    let (names, lines) = crate::ring::faces(&conn, now_ms(), &ring.items, paused).into_iter().unzip();
    let focus_running = crate::ring::focus_refusal(&conn).is_some();
    Ok(RingState { items: ring.items.iter().map(|s| s.key()).collect(), lit: ring.lit, names, lines, focus_running, paused })
}

/// The web ring's pick, by its place on the ring: it closes, then the segment does what it does.
#[tauri::command]
pub fn ring_pick(app: AppHandle, state: State<AppState>, index: usize) -> CmdResult<()> {
    ring_close(app.clone());
    let conn = state.db.lock().map_err(err)?;
    let Some(segment) = crate::ring::items(&conn).get(index).copied() else { return Ok(()) };
    if let Err(why) = crate::ring::perform(&app, &conn, segment) {
        crate::ring::tell(&app, &why);
    }
    Ok(())
}

#[tauri::command]
pub fn ring_close(app: AppHandle) {
    #[cfg(not(windows))]
    crate::ring::web::close(&app);
    #[cfg(windows)]
    let _ = app;
}

// ---------- Ledger's notes ----------

#[tauri::command]
pub fn get_notes(state: State<AppState>, query: Option<String>) -> CmdResult<Vec<crate::notebook::Note>> {
    let conn = state.db.lock().map_err(err)?;
    let mut found = crate::notebook::list(&conn, query.as_deref().unwrap_or("")).map_err(err)?;
    // One deleted in any window, waiting on its Undo, is out of every window's list.
    found.retain(|n| !crate::note_window::is_waiting(&n.id));
    // Pictures no note uses any more are checked here, during use, at most once a day.
    crate::note_pictures::sweep_daily(&conn, now_ms());
    Ok(found)
}

#[tauri::command]
pub fn add_note_picture(state: State<AppState>, data: String) -> CmdResult<String> {
    use base64::Engine;
    // Refused before decoding what couldn't be kept: base64 is 4 bytes to every 3.
    if data.len() > crate::note_pictures::MAX_BYTES / 3 * 4 + 8 {
        return Err("That picture is too big to keep.".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|_| "That isn't a picture.".to_string())?;
    let conn = state.db.lock().map_err(err)?;
    crate::note_pictures::add(&conn, &bytes, now_ms())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotePicture {
    url: String,
    /// Not on the relay yet, for want of room there.
    local_only: bool,
}

#[tauri::command]
pub fn note_picture(state: State<AppState>, id: String) -> CmdResult<Option<NotePicture>> {
    use base64::Engine;
    let conn = state.db.lock().map_err(err)?;
    Ok(crate::note_pictures::for_page(&conn, &id).map_err(err)?.map(|p| NotePicture {
        url: format!("data:{};base64,{}", p.mime, base64::engine::general_purpose::STANDARD.encode(&p.bytes)),
        local_only: p.held,
    }))
}

/// The picture on the clipboard as base64 PNG, for where the web view gives none on paste.
#[tauri::command]
pub fn clipboard_picture(app: AppHandle) -> Option<String> {
    use base64::Engine;
    let (_, _, png) = crate::clipboard::read_picture(&app)?;
    Some(base64::engine::general_purpose::STANDARD.encode(png))
}

#[tauri::command]
pub fn get_note(state: State<AppState>, id: String) -> CmdResult<Option<crate::notebook::Note>> {
    let conn = state.db.lock().map_err(err)?;
    if crate::note_window::is_waiting(&id) {
        return Ok(None);
    }
    crate::notebook::get(&conn, &id).map_err(err)
}

#[tauri::command]
pub fn new_note(app: AppHandle, window: tauri::Window, state: State<AppState>, text: String) -> CmdResult<crate::notebook::Note> {
    let conn = state.db.lock().map_err(err)?;
    let note = crate::notebook::create(&conn, &text, now_ms()).map_err(err)?;
    drop(conn);
    crate::note_window::changed(&app, &note.id, window.label(), false);
    Ok(note)
}

/// None when the note is gone, deleted on another computer since it was opened.
#[tauri::command]
pub fn save_note(app: AppHandle, window: tauri::Window, state: State<AppState>, id: String, body: String) -> CmdResult<Option<crate::notebook::Note>> {
    let conn = state.db.lock().map_err(err)?;
    let kept = crate::notebook::save(&conn, &id, &body, now_ms()).map_err(err)?;
    drop(conn);
    crate::note_window::changed(&app, &id, window.label(), kept.is_none());
    Ok(kept)
}

#[tauri::command]
pub fn pin_note(app: AppHandle, window: tauri::Window, state: State<AppState>, id: String, pinned: bool) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    crate::notebook::set_pinned(&conn, &id, pinned, now_ms()).map_err(err)?;
    drop(conn);
    crate::note_window::changed(&app, &id, window.label(), false);
    Ok(())
}

#[tauri::command]
pub fn set_note_paper(app: AppHandle, window: tauri::Window, state: State<AppState>, id: String, paper: String) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    crate::notebook::set_paper(&conn, &id, &paper, now_ms()).map_err(err)?;
    drop(conn);
    crate::note_window::changed(&app, &id, window.label(), false);
    Ok(())
}

#[tauri::command]
pub fn set_note_style(app: AppHandle, window: tauri::Window, state: State<AppState>, id: String, font: String, size: String, tint: String) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    crate::notebook::set_style(&conn, &id, &font, &size, &tint, now_ms()).map_err(err)?;
    drop(conn);
    crate::note_window::changed(&app, &id, window.label(), false);
    Ok(())
}

/// Deletes a note; the tasks it was attached to lose the link, here and on combined computers.
#[tauri::command]
pub fn remove_note(app: AppHandle, window: tauri::Window, id: String) -> CmdResult<()> {
    delete_note(&app, &id, window.label())
}

fn delete_note(app: &AppHandle, id: &str, from: &str) -> CmdResult<()> {
    crate::note_window::set_waiting(id, from, false);
    let state = app.state::<AppState>();
    let conn = state.db.lock().map_err(err)?;
    for task in crate::notebook::remove(&conn, id, now_ms()).map_err(err)? {
        sync::record(&conn, &format!("tasknote:{task}"), "")?;
    }
    drop(conn);
    let _ = app.emit("kairo:tasks", ());
    crate::note_window::changed(app, id, from, true);
    Ok(())
}

/// A note deleted in this window, waiting on its Undo: out of sight in every window at once, so
/// none shows it or lets it be typed in. `waiting` false is the Undo, bringing it back.
#[tauri::command]
pub fn hide_note(app: AppHandle, window: tauri::Window, id: String, waiting: bool) {
    crate::note_window::set_waiting(&id, window.label(), waiting);
    crate::note_window::changed(&app, &id, window.label(), waiting);
}

/// Deletes for good the notes waiting on window `from`'s Undo (everyone's for none), as when it
/// closes or Kairo quits without its page saying so.
pub(crate) fn finish_waiting_notes(app: &AppHandle, from: Option<&str>) {
    for id in crate::note_window::take_waiting(from) {
        if let Err(e) = delete_note(app, &id, from.unwrap_or("")) {
            eprintln!("cannot delete note {id}: {e}");
        }
    }
}

#[tauri::command]
pub fn set_task_note(app: AppHandle, state: State<AppState>, task: String, note: Option<String>) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    let note = note.filter(|n| !n.is_empty());
    tasks::set_note(&conn, &task, note.as_deref()).map_err(err)?;
    sync::record(&conn, &format!("tasknote:{task}"), note.as_deref().unwrap_or(""))?;
    tasks_changed(&app, &conn)
}

/// A task's repeat and steps travel as their own choice.
fn more_changed(conn: &rusqlite::Connection, id: &str) -> CmdResult<()> {
    match tasks::more_json(conn, id).map_err(err)? {
        Some(more) => sync::record(conn, &format!("taskmore:{id}"), &more),
        None => Ok(()),
    }
}

/// Gives a task its checklist; it's cleaned (trimmed, short, at most 30) before it's kept.
#[tauri::command]
pub fn set_task_steps(app: AppHandle, state: State<AppState>, id: String, steps: Vec<tasks::Step>) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    tasks::set_steps(&conn, &id, steps).map_err(err)?;
    more_changed(&conn, &id)?;
    tasks_changed(&app, &conn)
}

/// Gives a task its tags and Chrono project (by name; none for none); they're cleaned first.
#[tauri::command]
pub fn set_task_labels(app: AppHandle, state: State<AppState>, id: String, tags: Vec<String>, project: Option<String>) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    tasks::set_labels(&conn, &id, &tags, project.as_deref()).map_err(err)?;
    more_changed(&conn, &id)?;
    tasks_changed(&app, &conn)
}

/// Gives a task a moment to be reminded at (`open:<words>` or `focus`; none for none). Setting one
/// lets it remind again, so the moment marks it had are cleared and shared.
#[tauri::command]
pub fn set_task_when(app: AppHandle, state: State<AppState>, id: String, when: Option<String>) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    tasks::set_remind_when(&conn, &id, when.as_deref()).map_err(err)?;
    tasks::clear_when_marks(&conn, &id).map_err(err)?;
    more_changed(&conn, &id)?;
    if let Some(plan) = tasks::plan_json(&conn, &id).map_err(err)? {
        sync::record(&conn, &format!("taskplan:{id}"), &plan)?;
    }
    tasks_changed(&app, &conn)
}

/// Gives a task an estimate in minutes (none for none); one outside five minutes to a day is none.
#[tauri::command]
pub fn set_task_estimate(app: AppHandle, state: State<AppState>, id: String, minutes: Option<i64>) -> CmdResult<Vec<tasks::Task>> {
    let conn = state.db.lock().map_err(err)?;
    tasks::set_estimate(&conn, &id, minutes).map_err(err)?;
    more_changed(&conn, &id)?;
    tasks_changed(&app, &conn)
}

/// Asked by Ledger once typing in a note has stopped a while, so the edit reaches combined
/// computers without waiting for the next round.
#[tauri::command]
pub fn sync_soon(state: State<AppState>) {
    wake_sync(&state);
}

/// Pops a note out into its own small window, or switches the open one to it; no note pops out
/// the list of notes.
#[tauri::command]
pub fn pop_out_note(app: AppHandle, id: Option<String>) {
    crate::note_window::pop_out(&app, id.as_deref());
}

/// The note the pop-out window is on; none for the list.
#[tauri::command]
pub fn popped_note() -> Option<String> {
    crate::note_window::popped()
}

#[tauri::command]
pub fn note_on_top(app: AppHandle) -> bool {
    crate::note_window::on_top(&app)
}

#[tauri::command]
pub fn set_note_on_top(app: AppHandle, on: bool) -> CmdResult<()> {
    crate::note_window::set_on_top(&app, on).map_err(err)
}

/// Where Ledger was asked to open, once: "note:<id>" or "task:<id>".
#[tauri::command]
pub fn take_ledger_open(state: State<AppState>) -> CmdResult<Option<String>> {
    Ok(state.ledger_open.lock().map_err(err)?.take())
}

#[tauri::command]
pub fn set_ledger_settings(state: State<AppState>, reminders: bool, morning: String, day_from: String, day_to: String) -> CmdResult<crate::ledger::Settings> {
    let conn = state.db.lock().map_err(err)?;
    let s = crate::ledger::set(&conn, reminders, &morning, &day_from, &day_to)?;
    sync::record(&conn, "ledger:reminders", if s.reminders { "1" } else { "0" })?;
    sync::record(&conn, "ledger:morning", &s.morning)?;
    sync::record(&conn, "ledger:day_from", &s.day_from)?;
    sync::record(&conn, "ledger:day_to", &s.day_to)?;
    Ok(s)
}

#[tauri::command]
pub fn set_plan_nudge(state: State<AppState>, on: bool) -> CmdResult<crate::ledger::Settings> {
    let conn = state.db.lock().map_err(err)?;
    let s = crate::ledger::set_plan_nudge(&conn, on)?;
    sync::record(&conn, "ledger:plan_nudge", if s.plan_nudge { "1" } else { "0" })?;
    Ok(s)
}

#[tauri::command]
pub fn set_wrap_nudge(state: State<AppState>, on: bool) -> CmdResult<crate::ledger::Settings> {
    let conn = state.db.lock().map_err(err)?;
    let s = crate::ledger::set_wrap_nudge(&conn, on)?;
    sync::record(&conn, "ledger:wrap_nudge", if s.wrap_nudge { "1" } else { "0" })?;
    Ok(s)
}

#[tauri::command]
pub fn set_review_nudge(state: State<AppState>, on: bool) -> CmdResult<crate::ledger::Settings> {
    let conn = state.db.lock().map_err(err)?;
    let s = crate::ledger::set_review_nudge(&conn, on)?;
    sync::record(&conn, "ledger:review_nudge", if s.review_nudge { "1" } else { "0" })?;
    Ok(s)
}

/// The last week (its Monday) marked as reviewed; None before the first.
#[tauri::command]
pub fn get_reviewed_week(state: State<AppState>) -> CmdResult<Option<String>> {
    let conn = state.db.lock().map_err(err)?;
    crate::ledger::reviewed_week(&conn).map_err(err)
}

/// Marks a week (its Monday, "2026-11-02") as reviewed; the later of two computers' weeks is kept.
#[tauri::command]
pub fn mark_week_reviewed(state: State<AppState>, week: String) -> CmdResult<Option<String>> {
    let conn = state.db.lock().map_err(err)?;
    crate::ledger::apply(&conn, "review_done", &week)?;
    let kept = crate::ledger::reviewed_week(&conn).map_err(err)?;
    if let Some(kept) = &kept {
        sync::record(&conn, "ledger:review_done", kept)?;
    }
    Ok(kept)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockLists {
    lists: Vec<lists::BlockList>,
    /// The list sessions started by hand block; None blocks as usual.
    default: Option<String>,
}

fn block_lists(conn: &rusqlite::Connection) -> CmdResult<BlockLists> {
    Ok(BlockLists { lists: lists::list(conn).map_err(err)?, default: lists::default_list(conn).map_err(err)? })
}

/// Lists and slots both change when a list is renamed or taken away, so both travel.
fn record_lists(conn: &rusqlite::Connection) -> CmdResult<()> {
    sync::record(conn, "lists:block", &lists::to_json(conn).map_err(err)?)?;
    sync::record(conn, "schedule:focus", &schedule::to_json(conn).map_err(err)?)
}

#[tauri::command]
pub fn get_block_lists(state: State<AppState>) -> CmdResult<BlockLists> {
    let conn = state.db.lock().map_err(err)?;
    block_lists(&conn)
}

/// Adds a list, or with `old`, changes the list of that name.
#[tauri::command]
pub fn save_block_list(state: State<AppState>, old: Option<String>, name: String, keys: Vec<String>) -> CmdResult<BlockLists> {
    let conn = state.db.lock().map_err(err)?;
    lists::save(&conn, old.as_deref(), &name, keys).map_err(err)??;
    record_lists(&conn)?;
    block_lists(&conn)
}

#[tauri::command]
pub fn remove_block_list(state: State<AppState>, name: String) -> CmdResult<BlockLists> {
    let conn = state.db.lock().map_err(err)?;
    lists::remove(&conn, &name).map_err(err)?;
    record_lists(&conn)?;
    block_lists(&conn)
}

/// The times tracking pauses by itself.
#[tauri::command]
pub fn get_pause_schedule(state: State<AppState>) -> CmdResult<Vec<pause_schedule::Window>> {
    let conn = state.db.lock().map_err(err)?;
    pause_schedule::list(&conn).map_err(err)
}

#[tauri::command]
pub fn add_pause_window(state: State<AppState>, days: u8, start_min: u32, minutes: u32) -> CmdResult<Vec<pause_schedule::Window>> {
    let conn = state.db.lock().map_err(err)?;
    pause_schedule::add(&conn, days, start_min, minutes).map_err(err)??;
    pause_schedule::list(&conn).map_err(err)
}

#[tauri::command]
pub fn remove_pause_window(state: State<AppState>, id: i64) -> CmdResult<Vec<pause_schedule::Window>> {
    let conn = state.db.lock().map_err(err)?;
    pause_schedule::remove(&conn, id).map_err(err)?;
    pause_schedule::list(&conn).map_err(err)
}

/// The palette commands you made yourself.
#[tauri::command]
pub fn get_custom_commands(state: State<AppState>) -> CmdResult<Vec<custom_commands::CustomCommand>> {
    let conn = state.db.lock().map_err(err)?;
    custom_commands::list(&conn).map_err(err)
}

/// Adds a palette command, or with `old` changes the one of that name; says why when it can't.
#[tauri::command]
pub fn save_custom_command(app: AppHandle, state: State<AppState>, old: Option<String>, name: String, kind: custom_commands::Kind, target: String) -> CmdResult<Vec<custom_commands::CustomCommand>> {
    let conn = state.db.lock().map_err(err)?;
    custom_commands::save(&conn, old.as_deref(), &name, kind, &target).map_err(err)??;
    sync::record(&conn, "commands:custom", &custom_commands::to_json(&conn).map_err(err)?)?;
    commands_changed(&app, &conn);
    custom_commands::list(&conn).map_err(err)
}

#[tauri::command]
pub fn remove_custom_command(app: AppHandle, state: State<AppState>, name: String) -> CmdResult<Vec<custom_commands::CustomCommand>> {
    let conn = state.db.lock().map_err(err)?;
    custom_commands::remove(&conn, &name).map_err(err)?;
    sync::record(&conn, "commands:custom", &custom_commands::to_json(&conn).map_err(err)?)?;
    commands_changed(&app, &conn);
    custom_commands::list(&conn).map_err(err)
}

/// After the commands changed: their keys follow a rename or a removal, and keywords are read again.
fn commands_changed(app: &AppHandle, conn: &rusqlite::Connection) {
    crate::command_keys::refresh(app, conn);
    crate::keywords::refresh(app, conn);
}

/// Gives a text command a keyword, typed anywhere to paste it, or with "" takes it away.
#[tauri::command]
pub fn set_custom_keyword(app: AppHandle, state: State<AppState>, name: String, keyword: String) -> CmdResult<Vec<custom_commands::CustomCommand>> {
    let conn = state.db.lock().map_err(err)?;
    custom_commands::set_keyword(&conn, &name, &keyword).map_err(err)??;
    sync::record(&conn, "commands:custom", &custom_commands::to_json(&conn).map_err(err)?)?;
    crate::keywords::refresh(&app, &conn);
    custom_commands::list(&conn).map_err(err)
}

/// Gives a command keys of its own, or with "" takes them away; says why when it can't.
#[tauri::command]
pub fn set_custom_keys(app: AppHandle, state: State<AppState>, name: String, keys: String) -> CmdResult<Vec<custom_commands::CustomCommand>> {
    let conn = state.db.lock().map_err(err)?;
    crate::command_keys::change(&app, &conn, &name, &keys)?;
    custom_commands::list(&conn).map_err(err)
}

/// Whether keywords work here: "unavailable" on Wayland, "listening" once Kairo hears typing,
/// "waiting" when a keyword exists but the system hasn't let Kairo listen (a Mac asking for
/// Input Monitoring), and "idle" with no keywords yet.
#[tauri::command]
pub fn keywords_status(state: State<AppState>) -> CmdResult<String> {
    let conn = state.db.lock().map_err(err)?;
    let any = custom_commands::list(&conn).map_err(err)?.iter().any(|c| c.keyword.is_some());
    Ok(match (crate::keywords::available(), crate::keywords::listening(), any) {
        (false, _, _) => "unavailable",
        (true, true, _) => "listening",
        (true, false, true) => "waiting",
        (true, false, false) => "idle",
    }
    .into())
}

/// Makes the scripts folder (with an example the first time), opens it, and gives its path.
#[tauri::command]
pub fn open_scripts_folder(app: AppHandle) -> CmdResult<String> {
    let dir = crate::scripts::ensure_folder(&app).ok_or("Kairo couldn't make its scripts folder.")?;
    let path = dir.to_string_lossy().into_owned();
    if !platform::open_path(&path) {
        return Err(format!("Couldn't open {path}.").into());
    }
    Ok(path)
}

/// A script Kairo found, for settings to list.
#[derive(Serialize)]
pub struct ScriptInfo {
    title: String,
    file: String,
    description: Option<String>,
    argument: Option<String>,
    output: &'static str,
}

/// What the scripts folder holds: the scripts Kairo lists, and the files it leaves out for want of
/// a title line. Doesn't make the folder.
#[derive(Serialize)]
pub struct ScriptsFound {
    scripts: Vec<ScriptInfo>,
    skipped: Vec<String>,
}

#[tauri::command]
pub fn get_scripts(app: AppHandle) -> CmdResult<ScriptsFound> {
    let Some(dir) = crate::scripts::folder(&app) else { return Ok(ScriptsFound { scripts: Vec::new(), skipped: Vec::new() }) };
    let scripts = crate::scripts::list(&dir)
        .into_iter()
        .map(|s| ScriptInfo {
            file: std::path::Path::new(&s.path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            title: s.title,
            description: s.description,
            argument: s.argument,
            output: match s.output {
                crate::scripts::Output::Notify => "notify",
                crate::scripts::Output::Copy => "copy",
                crate::scripts::Output::Paste => "paste",
                crate::scripts::Output::Silent => "silent",
            },
        })
        .collect();
    Ok(ScriptsFound { scripts, skipped: crate::scripts::skipped(&dir) })
}

/// Saves where the open windows are as a layout of this name, over one of that name.
#[tauri::command]
pub fn save_layout(state: State<AppState>, name: String) -> CmdResult<Vec<crate::snap::Layout>> {
    if let Some(why) = platform::cant_move_windows() {
        return Err(why.into());
    }
    let conn = state.db.lock().map_err(err)?;
    crate::snap::save(&conn, &name, crate::snap::current()).map_err(err)??;
    crate::snap::list(&conn).map_err(err)
}

/// Saves your commands, layouts and scripts to one file; its name, or None when no place was picked.
#[tauri::command]
pub async fn export_setup(app: AppHandle) -> CmdResult<Option<String>> {
    let name = format!("Kairo setup {}.json", Local::now().format("%Y-%m-%d"));
    let Some(path) = save_path(&app, &name, "Kairo setup", "json") else { return Ok(None) };
    let setup = {
        let state = app.state::<AppState>();
        let conn = state.db.lock().map_err(err)?;
        crate::setup_file::build(&conn, crate::scripts::folder(&app).as_deref()).map_err(err)?
    };
    let json = serde_json::to_string_pretty(&setup).map_err(err)?;
    std::fs::write(&path, json).map_err(|e| format!("Couldn't save the file: {e}"))?;
    Ok(path.file_name().map(|n| n.to_string_lossy().into_owned()))
}

/// Adds what a setup file holds that isn't here yet, once the person has seen how much and said
/// yes. What is already here is never changed. Says what was added; None when they didn't pick a
/// file or said no.
#[tauri::command]
pub async fn import_setup(app: AppHandle) -> CmdResult<Option<String>> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let Some(from) = app.dialog().file().add_filter("Kairo setup", &["json"]).blocking_pick_file().and_then(|f| f.into_path().ok()) else {
        return Ok(None);
    };
    if std::fs::metadata(&from).map_err(|e| format!("Couldn't read the file: {e}"))?.len() > crate::setup_file::MAX_FILE_BYTES {
        return Err("That file is too big to be a Kairo setup.".into());
    }
    let text = std::fs::read_to_string(&from).map_err(|_| "Couldn't read that file as text.".to_string())?;
    let setup = crate::setup_file::parse(&text)?;
    let dir = crate::scripts::folder(&app);
    let new = {
        let state = app.state::<AppState>();
        let conn = state.db.lock().map_err(err)?;
        crate::setup_file::fresh(&conn, dir.as_deref(), &setup).map_err(err)?
    };
    if new.is_empty() {
        return Ok(Some("Nothing new in that file: all of it is already here.".into()));
    }
    let mut ask = format!("Add {} from this file? What is already here stays as it is.", new.says());
    if new.scripts > 0 {
        ask.push_str(" Scripts are programs: add them only if you trust where the file came from. A script runs only when you press Enter on it in the palette.");
    }
    let sure = app
        .dialog()
        .message(ask)
        .title("Add this setup?")
        .kind(if new.scripts > 0 { MessageDialogKind::Warning } else { MessageDialogKind::Info })
        .buttons(MessageDialogButtons::OkCancelCustom("Add".into(), "Cancel".into()))
        .blocking_show();
    if !sure {
        return Ok(None);
    }
    let state = app.state::<AppState>();
    let conn = state.db.lock().map_err(err)?;
    let added = crate::setup_file::apply(&conn, dir.as_deref(), &setup)?;
    if added.commands > 0 {
        sync::record(&conn, "commands:custom", &custom_commands::to_json(&conn).map_err(err)?)?;
        commands_changed(&app, &conn);
    }
    Ok(Some(format!("Added {}.", added.says())))
}

/// The saved window layouts.
#[tauri::command]
pub fn get_layouts(state: State<AppState>) -> CmdResult<Vec<crate::snap::Layout>> {
    let conn = state.db.lock().map_err(err)?;
    crate::snap::list(&conn).map_err(err)
}

/// Why windows can't be moved on this computer; None when they can.
#[tauri::command]
pub fn cant_move_windows() -> Option<String> {
    platform::cant_move_windows().map(str::to_string)
}

/// Which focus label puts a layout back; empty for none.
#[tauri::command]
pub fn set_layout_focus_label(state: State<AppState>, name: String, label: Option<String>) -> CmdResult<Vec<crate::snap::Layout>> {
    let conn = state.db.lock().map_err(err)?;
    crate::snap::set_focus_label(&conn, &name, label.as_deref()).map_err(err)?;
    crate::snap::list(&conn).map_err(err)
}

#[tauri::command]
pub fn remove_layout(state: State<AppState>, name: String) -> CmdResult<Vec<crate::snap::Layout>> {
    let conn = state.db.lock().map_err(err)?;
    crate::snap::remove(&conn, &name).map_err(err)?;
    crate::snap::list(&conn).map_err(err)
}

/// The saved focus modes.
#[tauri::command]
pub fn get_focus_modes(state: State<AppState>) -> CmdResult<Vec<focus_modes::FocusMode>> {
    let conn = state.db.lock().map_err(err)?;
    focus_modes::list(&conn).map_err(err)
}

/// Adds a focus mode, or with `old`, changes the mode of that name.
#[tauri::command]
pub fn save_focus_mode(state: State<AppState>, old: Option<String>, name: String, minutes: u32, list: Option<String>, layout: Option<String>, apps: Vec<focus_modes::ModeApp>) -> CmdResult<Vec<focus_modes::FocusMode>> {
    let conn = state.db.lock().map_err(err)?;
    focus_modes::save(&conn, old.as_deref(), &name, minutes, list.as_deref(), layout.as_deref(), apps).map_err(err)??;
    focus_modes::list(&conn).map_err(err)
}

#[tauri::command]
pub fn remove_focus_mode(state: State<AppState>, name: String) -> CmdResult<Vec<focus_modes::FocusMode>> {
    let conn = state.db.lock().map_err(err)?;
    focus_modes::remove(&conn, &name).map_err(err)?;
    focus_modes::list(&conn).map_err(err)
}

/// An installed app a mode can open: its name and the path it's opened by.
#[derive(Serialize)]
pub struct InstalledApp {
    name: String,
    path: String,
}

/// The apps the palette can open, for a mode to choose from.
#[tauri::command]
pub fn get_installed_apps(index: State<palette::Index>) -> Vec<InstalledApp> {
    let mut apps: Vec<InstalledApp> = index.get_or_list(palette::installed_apps).into_iter().map(|(name, path)| InstalledApp { name, path }).collect();
    apps.sort_by_key(|a| a.name.to_lowercase());
    apps
}

/// Starts the focus mode called `name`, as choosing it in the palette does: refused under strict
/// mode, with its apps opened and its layout put back.
#[tauri::command]
pub fn run_focus_mode(app: AppHandle, state: State<AppState>, index: State<palette::Index>, name: String) -> CmdResult<()> {
    // The apps are listed (once, then kept) before the database is held, so listing them never
    // keeps everything else waiting on it.
    index.get_or_list(palette::installed_apps);
    let conn = state.db.lock().map_err(err)?;
    palette::perform(&app, &conn, &index, &palette::search::Action::RunMode(name, None))
}

/// The list sessions started by hand block; None blocks as usual.
#[tauri::command]
pub fn set_default_block_list(state: State<AppState>, name: Option<String>) -> CmdResult<BlockLists> {
    let conn = state.db.lock().map_err(err)?;
    lists::set_default(&conn, name.as_deref()).map_err(err)?;
    block_lists(&conn)
}

/// Has a slot block a saved list instead of its own; None goes back to its own.
#[tauri::command]
pub fn set_slot_list(state: State<AppState>, id: i64, list: Option<String>) -> CmdResult<Vec<schedule::Slot>> {
    let conn = state.db.lock().map_err(err)?;
    schedule::set_list(&conn, id, list.as_deref()).map_err(err)?;
    sync::record(&conn, "schedule:focus", &schedule::to_json(&conn).map_err(err)?)?;
    schedule::list(&conn).map_err(err)
}

/// Ends, pauses, resumes or extends the running session, then returns it as it now stands.
#[tauri::command]
pub fn control_focus(state: State<AppState>, action: String, minutes: Option<u32>) -> CmdResult<FocusControl> {
    let conn = state.db.lock().map_err(err)?;
    let now = now_ms();
    // Strict mode makes ending early wait; the caller shows the countdown and asks again.
    if action == "stop" {
        if let Err(ready) = blocking::strict_gate(&conn, &state.strict_waits, "stop", now).map_err(err)? {
            return Ok(FocusControl { session: focus::active(&conn).map_err(err)?, wait_until: Some(ready) });
        }
    }
    match action.as_str() {
        "stop" => {
            // Ending a session that is running is a moment a task can be reminded at.
            let running = focus::active(&conn).map_err(err)?.is_some();
            focus::stop(&conn, now).inspect(|_| {
                if running {
                    reminders::announce(reminders::Moment::FocusEnded);
                }
            })
        }
        "pause" => focus::pause(&conn, now),
        "resume" => focus::resume(&conn, now),
        "extend" => focus::extend(&conn, minutes.unwrap_or(5)),
        other => return Err(format!("unknown focus action: {other}")),
    }
    .map_err(err)?;
    Ok(FocusControl { session: focus::active(&conn).map_err(err)?, wait_until: None })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusControl {
    /// The session as it now stands; None once it has ended.
    session: Option<focus::Active>,
    /// Set when strict mode held the action back: ask again at this time to confirm it.
    wait_until: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusOverview {
    today: focus::Stats,
    week: focus::Stats,
    all: focus::Stats,
    recent: Vec<focus::Block>,
    /// The last session's wrap-up, until it's dismissed or another starts.
    wrap_up: Option<crate::wrapup::WrapUp>,
    /// Today against the daily focus target; None with none set.
    target: Option<focus::Target>,
    /// The pomodoro cycle that's on, if one is: a round running or a break.
    cycle: Option<crate::pomodoro::Status>,
}

#[tauri::command]
pub fn get_projects(state: State<AppState>) -> CmdResult<Vec<projects::Project>> {
    let conn = state.db.lock().map_err(err)?;
    projects::list(&conn).map_err(err)
}

/// Adds a project, or with an id changes it; `keywords` are comma-separated. The projects then
/// travel to combined computers.
#[tauri::command]
pub fn save_project(state: State<AppState>, id: Option<i64>, name: String, keywords: String) -> CmdResult<Vec<projects::Project>> {
    let conn = state.db.lock().map_err(err)?;
    projects::save(&conn, id, &name, &keywords).map_err(err)?.ok_or("A project needs a name and at least one keyword.")?;
    sync::record(&conn, "projects:all", &projects::to_json(&conn).map_err(err)?)?;
    // Tasks in a renamed project carry the new name to combined computers.
    if id.is_some() {
        for task in tasks::in_project(&conn, name.trim()).map_err(err)? {
            more_changed(&conn, &task)?;
        }
    }
    projects::list(&conn).map_err(err)
}

/// A project's weekly target in minutes; 0 takes it away.
#[tauri::command]
pub fn set_project_target(state: State<AppState>, id: i64, minutes: u32) -> CmdResult<Vec<projects::Project>> {
    let conn = state.db.lock().map_err(err)?;
    projects::set_target(&conn, id, minutes).map_err(err)?;
    sync::record(&conn, "projects:all", &projects::to_json(&conn).map_err(err)?)?;
    projects::list(&conn).map_err(err)
}

#[tauri::command]
pub fn remove_project(state: State<AppState>, id: i64) -> CmdResult<Vec<projects::Project>> {
    let conn = state.db.lock().map_err(err)?;
    projects::remove(&conn, id).map_err(err)?;
    sync::record(&conn, "projects:all", &projects::to_json(&conn).map_err(err)?)?;
    projects::list(&conn).map_err(err)
}

/// Time in each project on the day `date` (default today); whose time follows the sidebar's choice
/// of computers. Week and Month bring their own.
#[tauri::command]
pub fn get_project_times(state: State<AppState>, date: Option<String>) -> CmdResult<Vec<projects::ProjectTime>> {
    let (from, to) = day_bounds(parse_day(date)?).ok_or("that date has no local midnight")?;
    let to = to.min(now_ms());
    let conn = state.db.lock().map_err(err)?;
    projects::totals(&conn, from, to, &sync::shown(&conn)?).map_err(err)
}

/// This week's time in the project called `name` and its weekly target, from every computer; none
/// when Chrono has no project of that name. For Ledger's list narrowed to a project.
#[tauri::command]
pub fn get_project_week(state: State<AppState>, name: String) -> CmdResult<Option<goals::ProjectWeek>> {
    let conn = state.db.lock().map_err(err)?;
    goals::project_week(&conn, &name, Local::now().date_naive(), now_ms()).map_err(err)
}

/// Where project `id`'s time came from over a day (`span` "day", in hours), or the week or month
/// (`span` "week" or "month", in days) holding `date` (default today); whose time follows the
/// sidebar's choice of computers.
#[tauri::command]
pub fn get_project_detail(state: State<AppState>, id: i64, date: Option<String>, span: String) -> CmdResult<projects::Detail> {
    let day = parse_day(date)?;
    let now = now_ms();
    let days: Vec<chrono::NaiveDate> = match span.as_str() {
        "week" => recap::week_start(day).iter_days().take(7).collect(),
        "month" => {
            let first = recap::month_start(day);
            first.iter_days().take_while(|d| d.month() == first.month()).collect()
        }
        "year" => recap::year_start(day).iter_days().take_while(|d| d.year() == day.year()).collect(),
        _ => vec![day],
    };
    let mut buckets: Vec<(i64, i64)> = days.iter().filter_map(|d| day_bounds(*d)).collect();
    if span == "year" {
        // A year goes by the month: each from its 1st to the next one's.
        let mut months: Vec<(i64, i64)> = Vec::new();
        for (d, b) in days.iter().zip(&buckets) {
            match months.last_mut() {
                Some(m) if d.day() != 1 => m.1 = b.1,
                _ => months.push(*b),
            }
        }
        buckets = months;
    } else if span != "week" && span != "month" {
        // A day goes by the hour; a day the clocks change on has 23 or 25 of them.
        let (from, to) = buckets.first().copied().ok_or("that date has no local midnight")?;
        buckets = (0..).map(|h| from + h * 3_600_000).take_while(|s| *s < to).map(|s| (s, (s + 3_600_000).min(to))).collect();
    }
    let buckets: Vec<(i64, i64)> = buckets.into_iter().map(|(f, t)| (f, t.min(now).max(f))).collect();
    let conn = state.db.lock().map_err(err)?;
    projects::detail(&conn, id, &buckets, &sync::shown(&conn)?).map_err(err)
}

#[tauri::command]
pub fn get_focus_schedule(state: State<AppState>) -> CmdResult<Vec<schedule::Slot>> {
    let conn = state.db.lock().map_err(err)?;
    schedule::list(&conn).map_err(err)
}

/// Adds a slot: `days` has Monday in bit 0 to Sunday in bit 6, `start_min` is minutes after
/// midnight. The whole schedule then travels to combined computers.
#[tauri::command]
pub fn add_focus_slot(state: State<AppState>, days: u8, start_min: u32, minutes: u32, label: Option<String>) -> CmdResult<Vec<schedule::Slot>> {
    let slot = schedule::tidy(days, start_min, minutes, label.as_deref()).ok_or("Pick at least one day.")?;
    let conn = state.db.lock().map_err(err)?;
    schedule::add(&conn, &slot).map_err(err)?;
    sync::record(&conn, "schedule:focus", &schedule::to_json(&conn).map_err(err)?)?;
    schedule::list(&conn).map_err(err)
}

/// Gives a slot its own list of `app:` and `site:` keys to block, or with None, the usual blocking.
#[tauri::command]
pub fn set_slot_blocks(state: State<AppState>, id: i64, blocks: Option<Vec<String>>) -> CmdResult<Vec<schedule::Slot>> {
    let conn = state.db.lock().map_err(err)?;
    schedule::set_blocks(&conn, id, blocks).map_err(err)?;
    sync::record(&conn, "schedule:focus", &schedule::to_json(&conn).map_err(err)?)?;
    schedule::list(&conn).map_err(err)
}

#[tauri::command]
pub fn remove_focus_slot(state: State<AppState>, id: i64) -> CmdResult<Vec<schedule::Slot>> {
    let conn = state.db.lock().map_err(err)?;
    schedule::remove(&conn, id).map_err(err)?;
    sync::record(&conn, "schedule:focus", &schedule::to_json(&conn).map_err(err)?)?;
    schedule::list(&conn).map_err(err)
}

/// Session counts and focused time for today, this week and ever, plus the latest sessions.
#[tauri::command]
pub fn get_focus_overview(state: State<AppState>) -> CmdResult<FocusOverview> {
    let today = Local::now().date_naive();
    let day_start = |d| day_bounds(d).map_or(0, |b| b.0);
    let conn = state.db.lock().map_err(err)?;
    let now = now_ms();
    Ok(FocusOverview {
        today: focus::stats(&conn, day_start(today), now, now).map_err(err)?,
        week: focus::stats(&conn, day_start(recap::week_start(today)), now, now).map_err(err)?,
        all: focus::stats(&conn, 0, now, now).map_err(err)?,
        recent: focus::recent(&conn, 40, now).map_err(err)?,
        wrap_up: crate::wrapup::latest(&conn, now).map_err(err)?,
        target: focus::target(&conn, today, now).map_err(err)?,
        cycle: crate::pomodoro::current(&conn, now).map_err(err)?,
    })
}

/// What a usual day's focus holds, in milliseconds, from the last four weeks; none until there are
/// enough days to say.
#[tauri::command]
pub fn get_focus_usual(state: State<AppState>) -> CmdResult<Option<i64>> {
    let conn = state.db.lock().map_err(err)?;
    focus::usual_day_ms(&conn, Local::now().date_naive(), now_ms()).map_err(err)
}

/// Puts the last session's wrap-up away.
#[tauri::command]
pub fn dismiss_focus_wrapup(state: State<AppState>) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    crate::wrapup::dismiss(&conn).map_err(err)
}

/// Focus sessions on one local day (default today), for the timeline.
#[tauri::command]
pub fn get_focus_blocks(state: State<AppState>, date: Option<String>) -> CmdResult<Vec<focus::Block>> {
    let (from, to) = day_bounds(parse_day(date)?).ok_or("that date has no local midnight")?;
    let conn = state.db.lock().map_err(err)?;
    focus::blocks(&conn, from, to, now_ms()).map_err(err)
}

#[tauri::command]
pub fn get_break_minutes(state: State<AppState>) -> CmdResult<u32> {
    let conn = state.db.lock().map_err(err)?;
    focus::break_minutes(&conn).map_err(err)
}

/// Minutes of unbroken screen time before a break reminder; 0 turns them off.
#[tauri::command]
pub fn set_break_minutes(state: State<AppState>, minutes: u32) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    focus::set_break_minutes(&conn, minutes).map_err(err)
}

/// The Monday-to-Sunday week containing `date` (default today), against the week before.
#[tauri::command]
pub fn get_week(state: State<AppState>, date: Option<String>) -> CmdResult<recap::Period> {
    let start = recap::week_start(parse_day(date)?);
    let conn = state.db.lock().map_err(err)?;
    recap::week_of(&conn, start, now_ms(), &sync::shown(&conn)?).map_err(err)
}

/// The year containing `date` (default today), against the year before.
#[tauri::command]
pub fn get_year(state: State<AppState>, date: Option<String>) -> CmdResult<recap::Period> {
    let first = recap::year_start(parse_day(date)?);
    let conn = state.db.lock().map_err(err)?;
    recap::year_of(&conn, first, now_ms(), &sync::shown(&conn)?).map_err(err)
}

/// The notes for the week containing `date` (default today).
#[tauri::command]
pub fn get_week_notes(state: State<AppState>, date: Option<String>) -> CmdResult<notes::Note> {
    let monday = recap::week_start(parse_day(date)?);
    let conn = state.db.lock().map_err(err)?;
    notes::get(&conn, monday).map_err(err)
}

/// Keeps the notes for the week containing `date`; both empty takes them away. They travel to
/// combined computers, one shared choice a week.
#[tauri::command]
pub fn set_week_notes(state: State<AppState>, date: Option<String>, well: String, change: String) -> CmdResult<notes::Note> {
    let monday = recap::week_start(parse_day(date)?);
    let conn = state.db.lock().map_err(err)?;
    let note = notes::set(&conn, monday, &well, &change).map_err(err)?;
    sync::record(&conn, &format!("notes:{monday}"), &notes::to_json(&note))?;
    Ok(note)
}

/// The weeks with notes whose Monday falls in the month (`span` "month") or year ("year")
/// containing `date`.
#[tauri::command]
pub fn get_notes_between(state: State<AppState>, date: Option<String>, span: String) -> CmdResult<Vec<notes::WeekNote>> {
    let day = parse_day(date)?;
    let (from, to) = if span == "year" {
        let first = recap::year_start(day);
        (first, first.with_month(12).and_then(|d| d.with_day(31)).unwrap_or(first))
    } else {
        let first = recap::month_start(day);
        (first, first.checked_add_months(chrono::Months::new(1)).and_then(|d| d.pred_opt()).unwrap_or(first))
    };
    let conn = state.db.lock().map_err(err)?;
    notes::between(&conn, from, to).map_err(err)
}

/// The month containing `date` (default today), against the month before.
#[tauri::command]
pub fn get_month(state: State<AppState>, date: Option<String>) -> CmdResult<recap::Period> {
    let first = recap::month_start(parse_day(date)?);
    let conn = state.db.lock().map_err(err)?;
    recap::month_of(&conn, first, now_ms(), &sync::shown(&conn)?).map_err(err)
}

#[tauri::command]
pub fn get_evening_summary(state: State<AppState>) -> CmdResult<evening::Settings> {
    let conn = state.db.lock().map_err(err)?;
    evening::settings(&conn).map_err(err)
}

/// `minute` is when to send it, in minutes after midnight.
#[tauri::command]
pub fn set_evening_summary(state: State<AppState>, enabled: bool, minute: u32) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    evening::set(&conn, enabled, minute).map_err(err)
}

#[tauri::command]
pub fn send_test_evening_summary(app: AppHandle, state: State<AppState>) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    evening::send_test(&app, &conn).map_err(err)
}

/// Stretches of half an hour or more away from this computer on one local day (default today),
/// still to be labelled.
#[tauri::command]
pub fn get_away(state: State<AppState>, date: Option<String>) -> CmdResult<Vec<away::Stretch>> {
    let (from, to) = day_bounds(parse_day(date)?).ok_or("that date has no local midnight")?;
    let conn = state.db.lock().map_err(err)?;
    // Time away during a meeting on the calendar labels itself rather than being asked about.
    away::label_meetings(&conn, now_ms()).map_err(err)?;
    away::stretches(&conn, from, to, now_ms()).map_err(err)
}

#[tauri::command]
pub fn get_calendar(state: State<AppState>) -> CmdResult<calendar::Status> {
    let conn = state.db.lock().map_err(err)?;
    calendar::status(&conn).map_err(err)
}

/// One meeting, for Ledger's calendar and the dashboard.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEvent {
    start_ms: i64,
    end_ms: i64,
    title: String,
    /// Whether it has a call to join; the call's address stays here (`join_meeting`).
    joinable: bool,
}

/// The meetings from the connected calendars between two times, earliest first. Only the days
/// the calendar keeps (two weeks either side of now) have any.
#[tauri::command]
pub fn get_calendar_events(state: State<AppState>, from_ms: i64, to_ms: i64) -> CmdResult<Vec<CalendarEvent>> {
    let conn = state.db.lock().map_err(err)?;
    let events = calendar::between(&conn, from_ms, to_ms).map_err(err)?;
    Ok(events.into_iter().map(|e| CalendarEvent { joinable: e.joinable().is_some(), start_ms: e.start_ms, end_ms: e.end_ms, title: e.title }).collect())
}

/// Opens the call of the meeting called `title` that starts at `start_ms`, in the browser: only a
/// link on a call service Kairo knows, whatever an older version kept.
#[tauri::command]
pub fn join_meeting(state: State<AppState>, start_ms: i64, title: String) -> CmdResult<()> {
    let link = calendar::link_of(&*state.db.lock().map_err(err)?, start_ms, &title).map_err(err)?.ok_or("That meeting has no call to join.")?;
    if calendar::call_service(&link).is_none() {
        return Err("That meeting has no call to join.".into());
    }
    if !platform::open_path(&link) {
        return Err("Couldn't open your browser.".into());
    }
    Ok(())
}

/// Keeps the calendar addresses given, one per line, and reads them at once; it waits on the
/// network, so it runs off the main thread.
#[tauri::command]
pub async fn set_calendar(app: AppHandle, urls: String) -> CmdResult<calendar::Status> {
    let state = app.state::<AppState>();
    {
        let conn = state.db.lock().map_err(err)?;
        calendar::set_urls(&conn, &urls)?;
    }
    // Read on a connection of its own, so Kairo's window isn't held up by the network.
    let db_path = app.path().app_data_dir().map_err(err)?.join("kairo.db");
    let conn = db::open(&db_path).map_err(err)?;
    calendar::read_now(&conn, now_ms()).map_err(err)
}

/// Labels a stretch away: "meeting", "call", "break" or "other"; it then counts as time.
#[tauri::command]
pub fn label_away(state: State<AppState>, start_ms: i64, end_ms: i64, kind: String) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    if away::label(&conn, start_ms, end_ms, &kind).map_err(err)? == 0 {
        return Err("That stretch has already changed; reopen Today to see it.".into());
    }
    nudge::invalidate(&state.window_cache);
    Ok(())
}

#[tauri::command]
pub fn dismiss_away(state: State<AppState>, start_ms: i64) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    away::dismiss(&conn, start_ms).map_err(err)
}

/// Progress on every goal and limit for one local day (default today), plus the streak before it.
#[tauri::command]
pub fn get_goals(state: State<AppState>, date: Option<String>) -> CmdResult<goals::DayGoals> {
    let date = parse_day(date)?;
    let conn = state.db.lock().map_err(err)?;
    goals::for_day(&conn, date, now_ms()).map_err(err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalSettings {
    productive_min: u32,
    distracting_max_min: u32,
    week_productive_min: u32,
    week_distracting_max_min: u32,
    /// The daily focus target.
    focus_min: u32,
}

#[tauri::command]
pub fn get_goal_settings(state: State<AppState>) -> CmdResult<GoalSettings> {
    let conn = state.db.lock().map_err(err)?;
    let (day, week) = (goals::load(&conn).map_err(err)?, goals::load_week(&conn).map_err(err)?);
    Ok(GoalSettings {
        productive_min: day.productive_min,
        distracting_max_min: day.distracting_max_min,
        week_productive_min: week.productive_min,
        week_distracting_max_min: week.distracting_max_min,
        focus_min: focus::target_minutes(&conn).map_err(err)?,
    })
}

/// `kind` is "productive" (a daily target), "distracting" (a daily cap), "focus" (the daily focus
/// target), or "week-productive" and "week-distracting" for the week; 0 minutes turns it off.
#[tauri::command]
pub fn set_goal(state: State<AppState>, kind: String, minutes: u32) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    if !goals::set_named_goal(&conn, &kind, minutes).map_err(err)? {
        return Err(format!("unknown goal: {kind}"));
    }
    sync::record(&conn, &format!("goal:{kind}"), &minutes.to_string())
}

/// Progress on the weekly goals for the week containing `date` (default this week), and the
/// streak of weeks before it that met them.
#[tauri::command]
pub fn get_week_goals(state: State<AppState>, date: Option<String>) -> CmdResult<goals::DayGoals> {
    let monday = recap::week_start(parse_day(date)?);
    let conn = state.db.lock().map_err(err)?;
    goals::for_week(&conn, monday, now_ms()).map_err(err)
}

/// A daily limit for `app:<exe>` or `site:<name>`; 0 minutes removes it.
#[tauri::command]
pub fn set_limit(state: State<AppState>, key: String, minutes: u32) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    goals::set_limit(&conn, &key, minutes).map_err(err)?;
    sync::record(&conn, &format!("limit:{key}"), &minutes.to_string())
}

/// Makes a daily limit block its app or site for the rest of the day once passed (`on`), or only
/// notify.
#[tauri::command]
pub fn set_limit_hard(state: State<AppState>, key: String, on: bool) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    goals::set_hard(&conn, &key, on).map_err(err)?;
    sync::record(&conn, &format!("hardlimit:{key}"), if on { "1" } else { "0" })
}

fn parse_mode(mode: &str) -> CmdResult<Mode> {
    Mode::parse(mode).ok_or_else(|| format!("unknown recording mode: {mode}"))
}

/// Takes effect on the collector's next tick.
#[tauri::command]
pub fn set_privacy_rule(state: State<AppState>, key: String, mode: String) -> CmdResult<()> {
    let parsed = parse_mode(&mode)?;
    let conn = state.db.lock().map_err(err)?;
    privacy::set_rule(&conn, &key, parsed).map_err(err)?;
    sync::record(&conn, &format!("privacy:{key}"), &mode)?;
    privacy::refresh(&conn, &state.privacy_rules).map_err(err)
}

/// Applies the current rule for `key` to history already recorded; returns sessions changed.
#[tauri::command]
pub fn apply_privacy_to_past(state: State<AppState>, key: String) -> CmdResult<usize> {
    let conn = state.db.lock().map_err(err)?;
    let mode = privacy::load(&conn).map_err(err)?.get(&key).copied().unwrap_or(Mode::Track);
    let changed = privacy::apply_to_past(&conn, &key, mode).map_err(err)?;
    nudge::invalidate(&state.window_cache);
    Ok(changed)
}

/// Days of history kept; 0 means forever.
#[tauri::command]
pub fn get_retention(state: State<AppState>) -> CmdResult<u32> {
    let conn = state.db.lock().map_err(err)?;
    privacy::retention_days(&conn).map_err(err)
}

/// Saves the setting and clears anything already past it; returns sessions changed.
#[tauri::command]
pub fn set_retention(state: State<AppState>, days: u32) -> CmdResult<usize> {
    let conn = state.db.lock().map_err(err)?;
    privacy::set_retention_days(&conn, days).map_err(err)?;
    let changed = privacy::prune(&conn, now_ms()).map_err(err)?;
    // What was deleted leaves the file as large as it was: given back once enough is free.
    privacy::compact(&conn).map_err(err)?;
    nudge::invalidate(&state.window_cache);
    Ok(changed)
}

/// Days window titles are kept for; 0 means as long as the history itself.
#[tauri::command]
pub fn get_title_days(state: State<AppState>) -> CmdResult<u32> {
    let conn = state.db.lock().map_err(err)?;
    privacy::title_days(&conn).map_err(err)
}

/// Saves the setting and blanks the titles already past it, keeping the time; returns sessions changed.
#[tauri::command]
pub fn set_title_days(state: State<AppState>, days: u32) -> CmdResult<usize> {
    let conn = state.db.lock().map_err(err)?;
    privacy::set_title_days(&conn, days).map_err(err)?;
    let changed = privacy::scrub_titles(&conn, now_ms()).map_err(err)?;
    privacy::compact(&conn).map_err(err)?;
    nudge::invalidate(&state.window_cache);
    Ok(changed)
}

/// `range` is "hour" (the last 60 minutes), "day" (`date`, default today) or "all".
#[tauri::command]
pub fn delete_history(state: State<AppState>, range: String, date: Option<String>) -> CmdResult<usize> {
    let conn = state.db.lock().map_err(err)?;
    let changed = match range.as_str() {
        "hour" => {
            let now = now_ms();
            privacy::delete_between(&conn, now - 60 * 60 * 1000, i64::MAX)
        }
        "day" => {
            let (from, to) = day_bounds(parse_day(date)?).ok_or("that date has no local midnight")?;
            privacy::delete_between(&conn, from, to)
        }
        "all" => privacy::delete_all(&conn),
        other => return Err(format!("unknown range: {other}")),
    }
    .map_err(err)?;
    privacy::compact(&conn).map_err(err)?;
    nudge::invalidate(&state.window_cache);
    Ok(changed)
}

#[tauri::command]
pub fn set_category(state: State<AppState>, key: String, category: String) -> CmdResult<()> {
    let parsed = Category::parse(&category).ok_or_else(|| format!("unknown category: {category}"))?;
    let conn = state.db.lock().map_err(err)?;
    analysis::set_category(&conn, &key, parsed).map_err(err)?;
    sync::record(&conn, &format!("category:{key}"), &category)?;
    nudge::invalidate(&state.window_cache);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    tracking: bool,
    /// The app in front right now and when you switched to it; None when idle or paused.
    app: Option<String>,
    since_ms: Option<i64>,
}

/// Resumes tracking if it's paused, as the tray's Resume tracking does; never pauses it.
#[tauri::command]
pub fn resume_tracking(app: AppHandle) {
    if crate::is_paused(&app) {
        crate::toggle_paused(&app);
    }
}

#[tauri::command]
pub fn get_status(state: State<AppState>) -> CmdResult<Status> {
    let tracking = !state.paused.load(Ordering::Relaxed);
    let conn = state.db.lock().map_err(err)?;
    let current = if tracking { db::current_activity(&conn, now_ms()).map_err(err)? } else { None };
    Ok(Status {
        tracking,
        app: current.as_ref().map(|c| c.app.clone()),
        since_ms: current.map(|c| c.since_ms),
    })
}

#[tauri::command]
pub fn get_heads_up(state: State<AppState>) -> CmdResult<Option<nudge::HeadsUp>> {
    let conn = state.db.lock().map_err(err)?;
    Ok(nudge::heads_up(&conn, &state.window_cache))
}

#[tauri::command]
pub fn dismiss_heads_up(state: State<AppState>) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    nudge::dismiss(&conn).map_err(err)
}

/// Whether copies are remembered for the palette's `clip` command.
#[tauri::command]
pub fn get_clipboard_history(state: State<AppState>) -> CmdResult<bool> {
    let conn = state.db.lock().map_err(err)?;
    crate::clipboard::enabled(&conn).map_err(err)
}

/// Turns the clipboard history on or off; off, it forgets everything at once.
#[tauri::command]
pub fn set_clipboard_history(app: AppHandle, state: State<AppState>, enabled: bool) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    crate::clipboard::set_enabled(&conn, enabled).map_err(err)?;
    app.state::<crate::clipboard::Shared>().set_on(enabled);
    Ok(())
}

#[tauri::command]
pub fn get_nudges_enabled(state: State<AppState>) -> CmdResult<bool> {
    let conn = state.db.lock().map_err(err)?;
    nudge::enabled(&conn).map_err(err)
}

#[tauri::command]
pub fn set_nudges_enabled(state: State<AppState>, enabled: bool) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    nudge::set_enabled(&conn, enabled).map_err(err)
}

#[tauri::command]
pub fn send_test_nudge(app: AppHandle, state: State<AppState>) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    let message = nudge::heads_up_ignoring_time(&conn, &state.window_cache).unwrap_or_else(nudge::sample);
    nudge::notify(&app, &message).map_err(err)
}

/// Sends the weekly review notification now, with this week's real line (or a note that there is
/// nothing yet), so the switch can be tried without waiting for Sunday. It marks nothing.
#[tauri::command]
pub fn send_test_review_nudge(app: AppHandle, state: State<AppState>) -> CmdResult<()> {
    use tauri_plugin_notification::NotificationExt;
    let conn = state.db.lock().map_err(err)?;
    let today = Local::now().date_naive();
    let monday = crate::recap::week_start(today);
    let from = day_bounds(monday).map_or(0, |b| b.0);
    let to = day_bounds(monday + chrono::Days::new(6)).map_or(i64::MAX, |b| b.1);
    let tasks = tasks::list(&conn, now_ms(), &tasks::today()).map_err(err)?;
    let body = reminders::review_line(&tasks, from, to).unwrap_or_else(|| "Nothing done or slipped yet this week".into());
    app.notification().builder().title("Review the week?").body(body).extra(reminders::OPENS, "review").show().map_err(err)
}

#[derive(Serialize)]
pub struct Autostart {
    available: bool,
    enabled: bool,
}

#[tauri::command]
pub fn get_autostart(app: AppHandle) -> Autostart {
    Autostart { available: startup::AVAILABLE, enabled: startup::is_enabled(&app) }
}

#[tauri::command]
pub fn set_autostart(app: AppHandle, enabled: bool) -> CmdResult<()> {
    startup::set_enabled(&app, enabled)
}

#[tauri::command]
pub fn get_extension_status(state: State<AppState>) -> browser::Status {
    browser::status(&state.browser_tab, state.browser_listening)
}

/// The browser extension's folder, bundled with Kairo, for "Load unpacked".
fn extension_dir(app: &AppHandle) -> CmdResult<std::path::PathBuf> {
    let dir = app.path().resource_dir().map_err(err)?.join("extension");
    if !dir.is_dir() {
        return Err(format!("the extension folder is missing: {}", dir.display()));
    }
    Ok(dir)
}

#[tauri::command]
pub fn open_extension_folder(app: AppHandle) -> CmdResult<()> {
    let opener = if cfg!(windows) { "explorer" } else if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(opener).arg(extension_dir(&app)?).spawn().map_err(err)?;
    Ok(())
}

/// "Allow 5 minutes" from the blocked window.
#[tauri::command]
pub fn allow_blocked(app: AppHandle, state: State<AppState>, key: String, reason: Option<String>) -> CmdResult<Option<i64>> {
    let conn = state.db.lock().map_err(err)?;
    let now = now_ms();
    // The pause before a distracting app waits a few seconds and lets it through for longer; only
    // while it applies, so it is no way around strict mode.
    if reason.as_deref() == Some("bump") && blocking::bump_on(&conn).map_err(err)? {
        if let Err(ready) = blocking::bump_gate(&state.strict_waits, &format!("allow:{key}"), now) {
            return Ok(Some(ready));
        }
        blocking::allow_for(&state.allowances, &key, now, blocking::BUMP_ALLOW_MINUTES);
        blocking::close_window(&app);
        return Ok(None);
    }
    // In strict mode this waits first; the window counts down and asks again.
    if let Err(ready) = blocking::strict_gate(&conn, &state.strict_waits, &format!("allow:{key}"), now).map_err(err)? {
        return Ok(Some(ready));
    }
    blocking::allow(&state.allowances, &key, now);
    blocking::close_window(&app);
    Ok(None)
}

#[tauri::command]
pub fn close_blocked(app: AppHandle) {
    blocking::close_window(&app);
}

#[tauri::command]
pub fn get_focus_blocking(state: State<AppState>) -> CmdResult<blocking::Settings> {
    let conn = state.db.lock().map_err(err)?;
    blocking::settings(&conn).map_err(err)
}

/// `which` is "enabled" (blocking during focus sessions) or "launchers" (closing game launchers).
#[tauri::command]
pub fn set_focus_blocking(state: State<AppState>, which: String, on: bool) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    // Otherwise switching blocking off would be the easy way around strict mode.
    if blocking::strict_now(&conn).map_err(err)? {
        return Err(blocking::STRICT_REFUSAL.into());
    }
    match blocking::set_setting(&conn, &which, on).map_err(err)? {
        true => Ok(()),
        false => Err(format!("unknown blocking setting: {which}")),
    }
}

/// "auto" (follow the category), "block" or "allow" during focus sessions.
#[tauri::command]
pub fn set_focus_rule(state: State<AppState>, key: String, rule: String) -> CmdResult<()> {
    let parsed = blocking::Rule::parse(&rule).ok_or_else(|| format!("unknown focus rule: {rule}"))?;
    let conn = state.db.lock().map_err(err)?;
    blocking::set_rule(&conn, &key, parsed).map_err(err)?;
    sync::record(&conn, &format!("focus:{key}"), &rule)
}

#[derive(Serialize)]
pub struct BrowserEntry {
    id: &'static str,
    name: &'static str,
}

/// Installed browsers the extension can go into.
#[tauri::command]
pub fn get_browsers() -> Vec<BrowserEntry> {
    browser::BROWSERS
        .iter()
        .filter(|(_, _, exe, _)| platform::app_path(exe).is_some())
        .map(|&(id, name, _, _)| BrowserEntry { id, name })
        .collect()
}

/// Opens a browser on its extensions page and returns the extension folder's path, for pasting
/// into "Load unpacked".
#[tauri::command]
pub fn open_extensions_page(app: AppHandle, id: String) -> CmdResult<String> {
    let dir = extension_dir(&app)?;
    let &(_, name, exe, page) = browser::BROWSERS.iter().find(|b| b.0 == id).ok_or_else(|| format!("unknown browser: {id}"))?;
    let path = platform::app_path(exe).ok_or_else(|| format!("{name} isn't installed"))?;
    std::process::Command::new(path).arg(page).spawn().map_err(err)?;
    Ok(dir.display().to_string())
}

/// Where the palette last asked this window to go, once; None when it hasn't.
#[tauri::command]
pub fn take_navigation(state: State<AppState>) -> CmdResult<Option<Navigation>> {
    Ok(state.navigation.lock().map_err(err)?.take())
}

/// Opens the dashboard, on `tab` when one is given.
#[tauri::command]
pub fn open_dashboard(app: AppHandle, tab: Option<String>) {
    crate::show_dashboard(&app, tab.as_deref());
}

/// The dashboard tab asked for, once; None when none was.
#[tauri::command]
pub fn take_dashboard_tab(state: State<AppState>) -> CmdResult<Option<String>> {
    Ok(state.dashboard_tab.lock().map_err(err)?.take())
}

/// Opens Chrono, on `view` when one is given, and on the control with id `target` there.
#[tauri::command]
pub fn open_chrono(app: AppHandle, view: Option<String>, target: Option<String>) {
    match view {
        Some(view) => crate::open_main_to(&app, &view, None, target.as_deref()),
        None => crate::show_main(&app),
    }
}

/// Opens the command palette.
#[tauri::command]
pub fn open_palette(app: AppHandle) {
    palette::toggle(&app);
}

// The web palette, on macOS and Linux; Windows draws its own (palette::native).

#[derive(Serialize)]
pub struct PaletteOpening {
    /// Today so far, for the footer.
    footer: String,
    /// "system", or a ground's id.
    appearance: String,
    /// Whether it opens as only its search bar.
    compact: bool,
}

/// Starts a fresh palette from what's known now. Off the main thread, since listing windows can
/// wait a moment for the desktop (KWin on Plasma).
#[tauri::command(async)]
pub fn palette_open(app: AppHandle, state: State<AppState>, index: State<palette::Index>, session: State<palette::Session>, worker: State<palette::files::Worker>) -> CmdResult<PaletteOpening> {
    let windows = palette::open_windows();
    let conn = state.db.lock().map_err(err)?;
    let (ctx, footer) = palette::context(&app, &conn, &index, windows);
    session.open(ctx);
    worker.opened();
    Ok(PaletteOpening { footer, appearance: appearance::get(&conn).map_err(err)?, compact: palette::compact(&conn).map_err(err)? })
}

/// What a query finds, typed in `mode` (a mode's key, or none); with nothing typed and no mode,
/// the suggestions. Files come later, as `palette:files`.
#[tauri::command]
pub fn palette_query(session: State<palette::Session>, worker: State<palette::files::Worker>, query: String, mode: Option<String>) -> palette::Results {
    let mode = mode.as_deref().and_then(palette::mode::Mode::from_key);
    let results = session.query(&query, mode);
    palette_ask_files(&session, &worker, &results, query);
    results
}

/// Asks for files to follow `results`, when the palette wants them for `query`: what's searched
/// is the text after a bubble a short word just became.
fn palette_ask_files(session: &palette::Session, worker: &palette::files::Worker, results: &palette::Results, query: String) {
    let query = results.text().map(str::to_string).unwrap_or(query);
    let mode = results.mode();
    if session.wants_files(&query, mode) {
        worker.ask_up_to(results.seq(), query, palette::files_wanted(mode));
    }
}

/// Icons for apps and files the palette shows, as data URLs by path. Apps' are kept for the rest
/// of the run; files' aren't, so the names of files searched for don't pile up in memory.
#[tauri::command]
pub fn palette_icons(state: State<AppState>, index: State<palette::Index>, session: State<palette::Session>, paths: Vec<String>) -> CmdResult<HashMap<String, String>> {
    let mut cache = state.icons.lock().map_err(err)?;
    let mut out = HashMap::new();
    for path in paths.into_iter().filter(|p| index.knows(p) || session.shows_icon(p)) {
        let url = if !index.knows(&path) && session.shows_file(&path) {
            palette::icon_url(&path)
        } else {
            // Shared with app icons, under a key that can't clash with a program's name.
            cache.entry(format!("path:{path}")).or_insert_with(|| palette::icon_url(&path)).clone()
        };
        if let Some(url) = url {
            out.insert(path, url);
        }
    }
    Ok(out)
}

/// The card for item `at` of the results numbered `seq`: a day, an answer or a focus plan.
/// None once newer results replaced them, or for an item without one.
#[tauri::command]
pub fn palette_card(state: State<AppState>, session: State<palette::Session>, seq: u64, at: usize) -> CmdResult<Option<palette::cards::Card>> {
    let Some(preview) = session.item(seq, at).and_then(|i| i.preview) else { return Ok(None) };
    let conn = state.db.lock().map_err(err)?;
    Ok(Some(palette::cards::card(&conn, &preview)))
}

/// Runs item `at` of the results numbered `seq`, then puts the palette away. A switch is flipped
/// with the palette left open, and the results asked again come back to show its new state; one
/// that refuses to flip comes back as it was, with why on its row's second line.
#[tauri::command]
pub fn palette_run(app: AppHandle, state: State<AppState>, index: State<palette::Index>, session: State<palette::Session>, worker: State<palette::files::Worker>, seq: u64, at: usize) -> CmdResult<Option<palette::Results>> {
    let item = session.item(seq, at).ok_or("The results changed as you chose; try again.")?;
    palette::note_taken(&*state.db.lock().map_err(err)?, &item);
    // A mode row puts the palette in that mode, with nothing typed after its bubble yet.
    if let palette::search::Action::EnterMode(mode) = item.action {
        return Ok(Some(session.query("", Some(mode))));
    }
    // Words wanted after a name: the name goes in the box, and its results come back.
    if let palette::search::Action::Type(text) = &item.action {
        let mut results = session.query(text, None);
        results.set_text(text);
        return Ok(Some(results));
    }
    if let palette::search::Action::Toggle(switch) = item.action {
        let flipped = palette::settings::flip(&app, &*state.db.lock().map_err(err)?, switch);
        let (query, mode) = session.last();
        let results = match flipped {
            Ok(on) => {
                session.set_switch(switch, on);
                session.query(&query, mode)
            }
            Err(why) => session.refused(switch, &why),
        };
        palette_ask_files(&session, &worker, &results, query);
        return Ok(Some(results));
    }
    palette_act(&app, &state, &index, &session, &worker, &item.action)
}

/// Runs what Ctrl+Enter (Command+Enter on a Mac) does for item `at` of the results numbered
/// `seq`, then puts the palette away; nothing for an item without a second action. One that acts
/// in place, like cancelling a timer, leaves the palette open on fresh results.
#[tauri::command]
pub fn palette_run_second(app: AppHandle, state: State<AppState>, index: State<palette::Index>, session: State<palette::Session>, worker: State<palette::files::Worker>, seq: u64, at: usize) -> CmdResult<Option<palette::Results>> {
    let item = session.item(seq, at).ok_or("The results changed as you chose; try again.")?;
    match item.second {
        Some((action, _)) => palette_act(&app, &state, &index, &session, &worker, &action),
        None => Ok(None),
    }
}

/// Does what an action says. One that acts in place (a theme, pausing a session) leaves the
/// palette open and returns what was typed asked again, now that things stand differently; a row
/// with nothing to do leaves it open as it is; anything else puts the palette away.
fn palette_act(app: &AppHandle, state: &AppState, index: &palette::Index, session: &palette::Session, worker: &palette::files::Worker, action: &palette::search::Action) -> CmdResult<Option<palette::Results>> {
    if action.acts_in_place() {
        {
            let conn = state.db.lock().map_err(err)?;
            palette::perform(app, &conn, index, action)?;
            session.set_live(palette::live(app, &conn));
        }
        let (query, mode) = session.last();
        let results = session.query(&query, mode);
        palette_ask_files(session, worker, &results, query);
        return Ok(Some(results));
    }
    if !action.keeps_palette_open() {
        palette_perform(app, state, index, action)?;
    }
    Ok(None)
}

/// Does what an item says and puts the palette away.
fn palette_perform(app: &AppHandle, state: &AppState, index: &palette::Index, action: &palette::search::Action) -> CmdResult<()> {
    // Kairo's window, or a file dialog, opens over where the palette was, and keeps the keyboard.
    let go = action.opens_window();
    if go {
        palette_hide_window(app, false);
    }
    let conn = state.db.lock().map_err(err)?;
    palette::perform(app, &conn, index, action)?;
    if !go {
        palette_hide_window(app, true);
    }
    Ok(())
}

#[tauri::command]
pub fn palette_hide(app: AppHandle) {
    palette_hide_window(&app, true);
}

/// Where the web palette's panel sits in its window, in points from each edge, so a Mac can put
/// frosted glass behind it. Elsewhere there's no glass to place.
#[tauri::command]
pub fn palette_glass(app: AppHandle, left: f64, top: f64, right: f64, bottom: f64) {
    #[cfg(target_os = "macos")]
    if let Some(window) = app.get_webview_window(palette::LABEL) {
        palette::web::panel::place_glass(&window, left, top, right, bottom);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, left, top, right, bottom);
}

fn palette_hide_window(app: &AppHandle, give_back: bool) {
    #[cfg(not(windows))]
    palette::web::hide(app, give_back);
    #[cfg(windows)]
    let _ = (app, give_back);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteSettings {
    shortcut: String,
    suggestions: bool,
    over_fullscreen: bool,
    search_files: bool,
    moment_titles: bool,
    /// "full" or "compact".
    look: &'static str,
}

#[tauri::command]
pub fn get_palette_settings(state: State<AppState>) -> CmdResult<PaletteSettings> {
    let conn = state.db.lock().map_err(err)?;
    Ok(PaletteSettings {
        shortcut: palette::shortcut(&conn).map_err(err)?,
        suggestions: palette::suggestions(&conn).map_err(err)?,
        over_fullscreen: palette::over_fullscreen(&conn).map_err(err)?,
        search_files: palette::search_files(&conn).map_err(err)?,
        moment_titles: palette::moment_titles(&conn).map_err(err)?,
        look: if palette::compact(&conn).map_err(err)? { "compact" } else { "full" },
    })
}

/// "full" or "compact"; anything else is refused.
#[tauri::command]
pub fn set_palette_look(state: State<AppState>, look: String) -> CmdResult<()> {
    let compact = match look.as_str() {
        "full" => false,
        "compact" => true,
        _ => return Err("That isn't a look the palette has.".into()),
    };
    let conn = state.db.lock().map_err(err)?;
    palette::set_compact(&conn, compact).map_err(err)
}

#[tauri::command]
pub fn set_palette_over_fullscreen(state: State<AppState>, on: bool) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    palette::set_over_fullscreen(&conn, on).map_err(err)
}

/// Fails, keeping the old one, when the keys can't be had.
#[tauri::command]
pub fn set_palette_shortcut(app: AppHandle, state: State<AppState>, shortcut: String) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    palette::change_shortcut(&app, &conn, &shortcut)
}

/// Settings is recording a shortcut (or has stopped): on Windows Alt+Space then isn't taken by
/// the window's own menu, so it can be chosen.
#[tauri::command]
pub fn recording_shortcut(app: AppHandle, window: tauri::WebviewWindow, on: bool) {
    crate::menukey::recording(&app, &window, on);
}

#[tauri::command]
pub fn set_palette_search_files(state: State<AppState>, on: bool) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    palette::set_search_files(&conn, on).map_err(err)
}

#[tauri::command]
pub fn set_palette_moment_titles(state: State<AppState>, on: bool) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    palette::set_moment_titles(&conn, on).map_err(err)
}

#[tauri::command]
pub fn set_palette_suggestions(state: State<AppState>, on: bool) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    palette::set_suggestions(&conn, on).map_err(err)
}

/// A search the palette can offer when nothing matches: its key and how it's named.
#[derive(Serialize)]
pub struct FallbackOption {
    key: String,
    label: String,
}

/// What can be offered when nothing matches (the web searches, then your links with `{query}`),
/// and what is, in order.
#[derive(Serialize)]
pub struct Fallbacks {
    options: Vec<FallbackOption>,
    chosen: Vec<String>,
}

#[tauri::command]
pub fn get_palette_fallbacks(state: State<AppState>) -> CmdResult<Fallbacks> {
    let conn = state.db.lock().map_err(err)?;
    let mut options: Vec<FallbackOption> = palette::search::WEB.iter().map(|(key, site, _)| FallbackOption { key: key.to_string(), label: format!("Search {site}") }).collect();
    for c in custom_commands::list(&conn).map_err(err)?.into_iter().filter(|c| c.takes_query()) {
        options.push(FallbackOption { key: format!("cmd:{}", c.name), label: format!("{} (opens {})", c.name, custom_commands::site(&c.target.replace(custom_commands::QUERY, "…"))) });
    }
    Ok(Fallbacks { options, chosen: palette::fallbacks(&conn).map_err(err)? })
}

#[tauri::command]
pub fn set_palette_fallbacks(state: State<AppState>, keys: Vec<String>) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    palette::set_fallbacks(&conn, &keys).map_err(err)
}

/// "system" (match the system), or a ground's id.
#[tauri::command]
pub fn get_appearance(state: State<AppState>) -> CmdResult<String> {
    let conn = state.db.lock().map_err(err)?;
    appearance::get(&conn).map_err(err)
}

#[tauri::command]
pub fn set_appearance(app: AppHandle, state: State<AppState>, mode: String) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    // Every open window repaints itself, Chrono's page included.
    appearance::choose(&app, &conn, &mode)
}

/// Icons for the apps in `exes`, as PNG data URLs, for those Kairo knows a program file for.
/// Each is read once and then kept for the rest of the run.
#[tauri::command]
pub fn get_app_icons(state: State<AppState>, exes: Vec<String>) -> CmdResult<HashMap<String, String>> {
    let conn = state.db.lock().map_err(err)?;
    let mut cache = state.icons.lock().map_err(err)?;
    let mut out = HashMap::new();
    for exe in exes {
        if !cache.contains_key(&exe) {
            let icon = db::app_path(&conn, &exe).map_err(err)?.and_then(|path| palette::program_icon_url(&path));
            cache.insert(exe.clone(), icon);
        }
        if let Some(Some(url)) = cache.get(&exe) {
            out.insert(exe, url.clone());
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn get_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Same as Kairo's settings' Updates → "Check for updates": the result arrives as a notification.
#[tauri::command]
pub fn check_for_updates(app: AppHandle) {
    tauri::async_runtime::spawn(async move { updater::check(&app, true).await });
}

#[tauri::command]
pub fn seed_demo_data(state: State<AppState>) -> CmdResult<usize> {
    let mut conn = state.db.lock().map_err(err)?;
    nudge::invalidate(&state.window_cache);
    demo::seed(&mut conn, 21).map_err(err)
}

#[tauri::command]
pub fn clear_demo_data(state: State<AppState>) -> CmdResult<usize> {
    let conn = state.db.lock().map_err(err)?;
    nudge::invalidate(&state.window_cache);
    demo::clear(&conn).map_err(err)
}

// ---------- your data ----------
// These wait on a file dialog, so they run off the main thread: as async commands for Settings,
// and on a thread of their own for the palette.

/// Where the user wants a file saved; None if they closed the dialog.
fn save_path(app: &AppHandle, name: &str, kind: &str, extension: &str) -> Option<std::path::PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    app.dialog().file().set_file_name(name).add_filter(kind, &[extension]).blocking_save_file()?.into_path().ok()
}

/// Saves tracked time as a spreadsheet; how many rows, or None when no place was picked.
pub fn export_time_dialog(app: &AppHandle) -> CmdResult<Option<usize>> {
    let name = format!("Chrono time {}.csv", Local::now().format("%Y-%m-%d"));
    let Some(path) = save_path(app, &name, "Spreadsheet", "csv") else { return Ok(None) };
    let state = app.state::<AppState>();
    let conn = state.db.lock().map_err(err)?;
    backup::export_csv(&conn, &path).map(Some)
}

#[tauri::command]
pub async fn export_time(app: AppHandle) -> CmdResult<Option<usize>> {
    export_time_dialog(&app)
}

/// Saves everything to one file; its name, or None when no place was picked.
pub fn backup_dialog(app: &AppHandle) -> CmdResult<Option<String>> {
    let name = format!("Kairo backup {}.kairo", Local::now().format("%Y-%m-%d"));
    let Some(path) = save_path(app, &name, "Kairo backup", "kairo") else { return Ok(None) };
    let state = app.state::<AppState>();
    let conn = state.db.lock().map_err(err)?;
    backup::backup(&conn, &path)?;
    Ok(path.file_name().map(|n| n.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn backup_data(app: AppHandle) -> CmdResult<Option<String>> {
    backup_dialog(&app)
}

#[tauri::command]
pub async fn restore_data(app: AppHandle) -> CmdResult<bool> {
    restore_dialog(&app)
}

/// Replaces what's here with a backup, once the user has picked it and said yes, and restarts
/// Kairo with it. What was here is saved first in Kairo's data folder. False when they didn't.
pub fn restore_dialog(app: &AppHandle) -> CmdResult<bool> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let Some(from) = app.dialog().file().add_filter("Kairo backup", &["kairo"]).blocking_pick_file().and_then(|f| f.into_path().ok()) else {
        return Ok(false);
    };
    let sure = app
        .dialog()
        .message("Kairo's history, categories, limits and settings, and Ledger's tasks and notes, become the backup's, and Kairo restarts. What's here now is kept as kairo-before-restore.kairo in Kairo's data folder.")
        .title("Restore this backup?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Restore".into(), "Cancel".into()))
        .blocking_show();
    if !sure {
        return Ok(false);
    }
    let before = app.path().app_data_dir().map_err(err)?.join("kairo-before-restore.kairo");
    {
        let state = app.state::<AppState>();
        let conn = state.db.lock().map_err(err)?;
        backup::restore(&conn, &from, &before)?;
    }
    // Everything that keeps settings in memory starts again from the restored ones.
    app.restart()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncState {
    /// "off", "folder" or "relay".
    mode: &'static str,
    /// The synced folder, while combining through one.
    folder: Option<String>,
    computers: Vec<sync::Computer>,
    /// This computer's name, as the others see it.
    name: String,
    /// Whose time the views show: "all", "this" or a computer's id.
    shown: String,
    /// When this computer last synced through the relay.
    synced_ms: Option<i64>,
    /// What went wrong with the relay since, or "unlinked" when another computer started over.
    error: Option<String>,
}

fn sync_state(conn: &rusqlite::Connection) -> CmdResult<SyncState> {
    let folder = sync::folder(conn)?.map(|f| f.display().to_string());
    let mode = match (&folder, sync::relay::group(conn)?) {
        (Some(_), _) => "folder",
        (None, Some(_)) => "relay",
        (None, None) => "off",
    };
    let (synced_ms, error) = sync::relay_status(conn)?;
    Ok(SyncState { mode, folder, computers: sync::computers(conn)?, name: sync::device_name(), shown: sync::shown(conn)?, synced_ms, error })
}

/// Runs `work` on a thread of its own and waits for it: the relay is reached with blocking calls,
/// which mustn't run on the async runtime's threads.
fn off_runtime<T: Send>(work: impl FnOnce() -> T + Send) -> T {
    std::thread::scope(|s| s.spawn(work).join().expect("relay worker thread"))
}

fn wake_sync(state: &AppState) {
    if let Ok(wake) = state.sync_now.lock() {
        let _ = wake.send(());
    }
}

fn show_code(app: AppHandle, start_over: bool) -> CmdResult<sync::link::Linking> {
    let state = app.state::<AppState>();
    let (shared, path) = (state.linking.clone(), state.db_path.clone());
    let handle = app.clone();
    let linking = off_runtime(|| {
        sync::link::host(&shared, std::sync::Arc::new(sync::relay::Http::default()), &path, start_over, std::time::Duration::from_secs(1), move || {
            wake_sync(&handle.state::<AppState>());
            let _ = handle.emit("kairo:sync", ());
        })
    })?;
    if start_over {
        // The others' time has left this computer.
        wake_sync(&state);
        let _ = app.emit("kairo:sync", ());
    }
    Ok(linking)
}

/// Shows a code another computer can type to link with this one.
#[tauri::command(async)]
pub fn pair_start(app: AppHandle) -> CmdResult<sync::link::Linking> {
    show_code(app, false)
}

/// Deletes this computer's group from the relay, starts a new one with this computer alone, and
/// shows a code to link the others again.
#[tauri::command(async)]
pub fn start_over(app: AppHandle) -> CmdResult<sync::link::Linking> {
    show_code(app, true)
}

/// The code being shown and how it's going, if one is.
#[tauri::command]
pub fn pair_status(state: State<AppState>) -> Option<sync::link::Linking> {
    state.linking.status()
}

#[tauri::command]
pub fn pair_cancel(state: State<AppState>) {
    state.linking.cancel();
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Joined {
    /// The name of the computer whose code it was.
    from: String,
    sync: SyncState,
}

/// Links this computer with a code another one shows.
#[tauri::command(async)]
pub fn pair_join(app: AppHandle, code: String) -> CmdResult<Joined> {
    let state = app.state::<AppState>();
    let (shared, path) = (state.linking.clone(), state.db_path.clone());
    let from = off_runtime(|| sync::link::join(&shared, &sync::relay::Http::default(), &path, &code))?;
    wake_sync(&state);
    let _ = app.emit("kairo:sync", ());
    let conn = state.db.lock().map_err(err)?;
    Ok(Joined { from, sync: sync_state(&conn)? })
}

#[tauri::command]
pub fn get_sync(state: State<AppState>) -> CmdResult<SyncState> {
    let conn = state.db.lock().map_err(err)?;
    sync_state(&conn)
}

/// Shows every computer's time, this one's, or another's ("all", "this" or its id).
#[tauri::command]
pub fn set_shown_computer(state: State<AppState>, computer: String) -> CmdResult<()> {
    let conn = state.db.lock().map_err(err)?;
    sync::set_shown(&conn, &computer)
}

/// Starts combining through a folder the user picks; None when they closed the dialog.
#[tauri::command]
pub async fn choose_sync_folder(app: AppHandle) -> CmdResult<Option<SyncState>> {
    use tauri_plugin_dialog::DialogExt;
    let Some(dir) = app.dialog().file().set_title("A folder your cloud drive syncs").blocking_pick_folder().and_then(|f| f.into_path().ok())
    else {
        return Ok(None);
    };
    let state = app.state::<AppState>();
    // A code still showing would otherwise link this computer later and drop the folder.
    state.linking.cancel();
    {
        let conn = state.db.lock().map_err(err)?;
        if sync::relay::group(&conn)?.is_some() {
            return Err("Stop combining through the relay first.".into());
        }
        sync::begin(&conn, &dir)?;
    }
    // The first round can read every picture the notes refer to, so it runs on a connection of its
    // own, not holding the app's lock, which every window's commands wait on.
    let path = state.db_path.clone();
    let came_in = off_runtime(|| db::open(&path).map_err(err).and_then(|conn| sync::run_once(&conn, now_ms())))?;
    let conn = state.db.lock().map_err(err)?;
    if came_in {
        privacy::refresh(&conn, &state.privacy_rules).map_err(err)?;
    }
    nudge::invalidate(&state.window_cache);
    let _ = app.emit("kairo:sync", ());
    sync_state(&conn).map(Some)
}

#[tauri::command(async)]
pub fn stop_sync(app: AppHandle) -> CmdResult<SyncState> {
    let state = app.state::<AppState>();
    state.linking.cancel();
    let through_relay = sync::relay::group(&*state.db.lock().map_err(err)?)?.is_some();
    if through_relay {
        // Off the shared connection: taking this computer's files off the relay needs the network.
        // The group is forgotten even when the relay can't be reached.
        let path = state.db_path.clone();
        let left = off_runtime(|| db::open(&path).map_err(err).and_then(|conn| sync::leave_relay(&conn, std::sync::Arc::new(sync::relay::Http::default()))));
        if let Err(e) = left {
            eprintln!("sync: leaving the relay: {e}");
        }
    }
    let conn = state.db.lock().map_err(err)?;
    sync::stop(&conn)?;
    nudge::invalidate(&state.window_cache);
    // Chrono, if it's open, shows whose time it shows from this.
    let _ = app.emit("kairo:sync", ());
    sync_state(&conn)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_30_days_are_30_calendar_days_with_today() {
        let today = NaiveDate::from_ymd_opt(2026, 11, 16).unwrap();
        let from = patterns_from(today, 30, 0);
        assert_eq!(from, day_bounds(NaiveDate::from_ymd_opt(2026, 10, 18).unwrap()).unwrap().0);
        // Counting the days with time from there gives 30 at most, today included.
        let days = (0..).map(|n| today - chrono::Duration::days(n)).take_while(|d| day_bounds(*d).unwrap().0 >= from).count();
        assert_eq!(days, 30);
        assert_eq!(patterns_from(today, 1, 0), day_bounds(today).unwrap().0);
    }

    #[test]
    fn day_bounds_span_one_local_day() {
        let date = NaiveDate::from_ymd_opt(2026, 3, 29).unwrap();
        let (from, to) = day_bounds(date).unwrap();
        assert!((23..=25).contains(&((to - from) / (60 * 60 * 1000))));
        assert_eq!(Local.timestamp_millis_opt(from).unwrap().date_naive(), date);
        assert_eq!(Local.timestamp_millis_opt(to).unwrap().date_naive(), date.succ_opt().unwrap());
    }
}
