//! The command palette: a small window a global shortcut brings up over whatever you're doing, to
//! open apps, jump around Kairo and run its actions. Windows draws it natively (`native`); macOS
//! and Linux show a small page in a web view (`web`, `src/palette.ts`). Both show what `search`
//! finds in what's gathered here: the installed apps, today so far, and the settings.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::{Local, NaiveDate, TimeZone};
use rusqlite::{Connection, Result};
use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_global_shortcut::GlobalShortcutExt;

use crate::analysis::Category;
use crate::goals::Kind;
use crate::{db, focus, goals};
use mode::Mode;
use search::{fmt_dur, Action, Context, Glyph, Icon, Item, Tone};

pub mod address;
pub mod app_rows;
pub mod calc;
pub mod cards;
pub mod commands;
pub mod devtools;
pub mod emoji;
pub mod recent;
pub mod files;
pub mod mode;
#[cfg(windows)]
pub mod native;
pub mod colors;
pub mod search;
pub mod timezones;
pub mod settings;
pub mod tools;
#[cfg(not(windows))]
pub mod web;

/// The web palette's window; Windows has none of these.
pub const LABEL: &str = "palette";
/// On a Mac, Ctrl+Space switches input sources, and Option+Space is where launchers live.
pub const DEFAULT_SHORTCUT: &str = if cfg!(target_os = "macos") { "Alt+Space" } else { "Ctrl+Space" };
const SHORTCUT_KEY: &str = "palette_shortcut";
const SUGGESTIONS_KEY: &str = "palette_suggestions";
/// What's offered when nothing matches, in order: a web search's short word (`g`, `ddg`) or
/// `cmd:<name>` for one of your links with `{query}`; comma-separated.
const FALLBACKS_KEY: &str = "palette_fallbacks";
const LOOK_KEY: &str = "palette_look";
const SEARCH_FILES_KEY: &str = "palette_search_files";
const MOMENT_TITLES_KEY: &str = "palette_moment_titles";
const OVER_FULLSCREEN_KEY: &str = "palette_over_fullscreen";
/// Whether the shortcut opens the palette over a game or full-screen app too, as saved; kept
/// here so each key press needn't ask the database.
static OVER_FULLSCREEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// The installed apps are listed again this often, in the background, so new installs show up.
const INDEX_FOR_MS: i64 = 5 * 60_000;
/// Usage counts toward an app's rank over this window.
const USAGE_WINDOW_MS: i64 = 30 * 24 * 60 * 60_000;
/// Entries that aren't apps: uninstallers, readmes, links to websites.
const NOISE: &[&str] = &["uninstall", "readme", "read me", "release notes", "website", "documentation", "license", "help", "manual"];

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppEntry {
    name: String,
    /// What gets opened: a Start menu shortcut, an app bundle or a desktop entry.
    path: String,
    /// Time spent in an app of the same name over the last 30 days, for ranking.
    used_ms: i64,
}

/// The installed apps (name, what opens it), listed in the background and kept: asking Windows'
/// shell for them takes a noticeable moment, which the palette mustn't wait on as it opens.
#[derive(Default)]
pub struct Index(Mutex<Option<Vec<(String, String)>>>);

impl Index {
    /// Whether `path` is one of the apps last listed.
    pub fn knows(&self, path: &str) -> bool {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|apps| apps.iter().any(|(_, p)| p == path))
    }

    /// The apps as last listed, however long ago; `list`ed only when there are none yet.
    pub fn get_or_list(&self, list: impl FnOnce() -> Vec<(String, String)>) -> Vec<(String, String)> {
        let mut kept = self.0.lock().unwrap_or_else(|e| e.into_inner());
        kept.get_or_insert_with(list).clone()
    }

    pub fn replace(&self, apps: Vec<(String, String)>) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(apps);
    }
}

/// Lists the installed apps now and then every few minutes, on a thread of its own, so new
/// installs show up and opening the palette never waits for the list.
pub fn keep_index_fresh(app: &AppHandle) {
    let app = app.clone();
    let _ = std::thread::Builder::new().name("kairo-apps".into()).spawn(move || loop {
        let apps = installed_apps();
        if let Some(index) = tauri::Manager::try_state::<Index>(&app) {
            index.replace(apps);
        }
        std::thread::sleep(std::time::Duration::from_millis(INDEX_FOR_MS as u64));
    });
}

/// Prints what the palette would list as open windows: id, process, title and program, a line
/// each.
pub fn print_windows() {
    #[cfg(windows)]
    files::attach_console();
    for w in crate::platform::switchable(crate::platform::open_windows(), std::process::id()) {
        println!("{}\t{}\t{}\t{}", w.id, w.pid, w.title, w.path.unwrap_or_default());
    }
}

/// The open windows the palette can switch to, named and with their program for an icon. Taken
/// before anything locks the database: on Plasma it waits a moment for KWin.
pub fn open_windows() -> Vec<search::WindowEntry> {
    crate::platform::switchable(crate::platform::open_windows(), std::process::id()).into_iter().map(window_entry).collect()
}

/// A window as the palette shows it. Its title helps name the app: Store apps all run in one
/// host program, which names them only through their windows.
fn window_entry(w: crate::platform::OpenWindow) -> search::WindowEntry {
    let app = w.path.as_deref().map_or(String::new(), |p| crate::classify::app_name(p, &crate::classify::exe_stem(p), &w.title));
    search::WindowEntry { id: w.id, title: w.title, app, icon: w.path }
}

/// Opens the palette, or puts it away if it's open.
pub fn toggle(app: &AppHandle) {
    #[cfg(windows)]
    {
        let _ = app;
        native::toggle();
    }
    #[cfg(not(windows))]
    web::toggle(app);
}

// ---------- the installed apps ----------

/// Files under `dir`, `depth` folders down at most, whose names end in `extension`, by name.
/// Folders that end in it count as files: a Mac app is a folder.
fn walk(dir: &Path, depth: u32, extension: &str, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|e| e.eq_ignore_ascii_case(extension)) {
            if let Some(name) = path.file_stem().and_then(|s| s.to_str()) {
                out.push((name.to_string(), path));
            }
        } else if depth > 0 && path.is_dir() {
            walk(&path, depth - 1, extension, out);
        }
    }
}

/// The Start menu's All apps list, the way Windows shows it: programs, Store apps, and games
/// that launchers like Steam add as links. Should Windows not give it, its shortcut folders,
/// yours before the machine's so yours win on a shared name.
#[cfg(windows)]
fn app_files() -> Vec<(String, String)> {
    if let Some(apps) = crate::platform::start_apps().filter(|a| !a.is_empty()) {
        return apps;
    }
    let programs = |base: Option<std::ffi::OsString>| base.map(|b| PathBuf::from(b).join(r"Microsoft\Windows\Start Menu\Programs"));
    let mut found = Vec::new();
    for dir in [programs(std::env::var_os("APPDATA")), programs(std::env::var_os("ProgramData"))].into_iter().flatten() {
        walk(&dir, 4, "lnk", &mut found);
    }
    found.into_iter().map(|(name, path)| (name, path.display().to_string())).collect()
}

/// App bundles where a Mac keeps them, one folder down for the likes of Utilities.
#[cfg(target_os = "macos")]
fn app_files() -> Vec<(String, String)> {
    let home = std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Applications"));
    let dirs = [Some(PathBuf::from("/Applications")), Some(PathBuf::from("/System/Applications")), home];
    let mut found = Vec::new();
    for dir in dirs.into_iter().flatten() {
        walk(&dir, 1, "app", &mut found);
    }
    found.into_iter().map(|(name, path)| (name, path.display().to_string())).collect()
}

/// Desktop entries, as a Linux app menu lists them: yours first, then each data folder's, and an
/// entry yours hides or overrides stays that way.
#[cfg(not(any(windows, target_os = "macos")))]
fn app_files() -> Vec<(String, String)> {
    let mut seen = std::collections::HashSet::new();
    let mut found = Vec::new();
    for dir in linux::data_dirs() {
        let mut files = Vec::new();
        walk(&dir.join("applications"), 3, "desktop", &mut files);
        for (_, path) in files {
            let Some(id) = path.file_name().map(|n| n.to_os_string()) else { continue };
            if !seen.insert(id) {
                continue;
            }
            if let Some(entry) = std::fs::read_to_string(&path).ok().and_then(|text| linux::DesktopEntry::parse(&text)) {
                found.push((entry.name, path.display().to_string()));
            }
        }
    }
    found
}

/// Every app the palette can open, by name, without the noise or repeats.
pub fn installed_apps() -> Vec<(String, String)> {
    let mut seen = std::collections::HashSet::new();
    app_files()
        .into_iter()
        .filter(|(name, _)| {
            let lower = name.to_lowercase();
            !NOISE.iter().any(|n| lower.contains(n)) && seen.insert(lower)
        })
        .collect()
}

fn usage(conn: &Connection, now: i64) -> Result<HashMap<String, i64>> {
    let mut stmt = conn.prepare(
        "SELECT lower(app), SUM(end_ms - start_ms) FROM sessions
         WHERE idle = 0 AND demo = 0 AND start_ms >= ?1 GROUP BY lower(app)",
    )?;
    let rows = stmt.query_map([now - USAGE_WINDOW_MS], |r| Ok((r.get(0)?, r.get(1)?)))?;
    rows.collect()
}

/// The apps the palette can open, most used first.
pub fn apps(conn: &Connection, index: &Index, now: i64) -> Result<Vec<AppEntry>> {
    let used = usage(conn, now)?;
    let mut apps: Vec<AppEntry> = index
        .get_or_list(installed_apps)
        .into_iter()
        .map(|(name, path)| {
            let used_ms = used.get(&name.to_lowercase()).copied().unwrap_or(0);
            AppEntry { name, path, used_ms }
        })
        .collect();
    apps.sort_by(|a, b| b.used_ms.cmp(&a.used_ms).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(apps)
}

/// Opens an app, but only one the palette listed, never an arbitrary path.
pub fn launch(index: &Index, path: &str) -> std::result::Result<(), String> {
    if !index.knows(path) {
        return Err("That isn't one of the apps Kairo found installed.".into());
    }
    if crate::platform::open_path(path) {
        Ok(())
    } else {
        Err("It couldn't be opened.".into())
    }
}

/// An app's icon for the web palette, as a data URL; None leaves its letter.
pub fn icon_url(path: &str) -> Option<String> {
    use base64::Engine;
    #[cfg(not(any(windows, target_os = "macos")))]
    let (mime, data) = linux::icon(path)?;
    #[cfg(any(windows, target_os = "macos"))]
    let (mime, data) = ("image/png", crate::platform::icon_png(path)?);
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(data)))
}

/// The icon of a program Kairo tracked, by its file, for Kairo's pages; on Linux, the icon of
/// the desktop entry that runs it.
pub fn program_icon_url(path: &str) -> Option<String> {
    #[cfg(not(any(windows, target_os = "macos")))]
    let path = &linux::entry_for_program(path, &app_files())?;
    icon_url(path)
}

// ---------- settings ----------

pub fn shortcut(conn: &Connection) -> Result<String> {
    Ok(db::get_setting(conn, SHORTCUT_KEY)?.unwrap_or_else(|| DEFAULT_SHORTCUT.to_string()))
}

pub fn suggestions(conn: &Connection) -> Result<bool> {
    Ok(db::get_setting(conn, SUGGESTIONS_KEY)?.as_deref() != Some("0"))
}

pub fn set_suggestions(conn: &Connection, on: bool) -> Result<()> {
    db::set_setting(conn, SUGGESTIONS_KEY, if on { "1" } else { "0" })
}

/// What's offered when nothing matches: a Google search until chosen otherwise.
pub fn fallbacks(conn: &Connection) -> Result<Vec<String>> {
    Ok(match db::get_setting(conn, FALLBACKS_KEY)? {
        None => vec![search::WEB[0].0.to_string()],
        Some(list) => list.split(',').map(str::trim).filter(|k| !k.is_empty()).map(String::from).collect(),
    })
}

/// Keeps the fallbacks chosen, in this order; ones that aren't a web search or a link command
/// are left out.
pub fn set_fallbacks(conn: &Connection, keys: &[String]) -> Result<()> {
    let known: Vec<&str> = keys
        .iter()
        .map(|k| k.trim())
        .filter(|k| search::WEB.iter().any(|(word, _, _)| word == k) || k.strip_prefix("cmd:").is_some_and(|n| !n.trim().is_empty() && !n.contains(',')))
        .collect();
    db::set_setting(conn, FALLBACKS_KEY, &known.join(","))
}

/// Whether the palette opens as only its search bar, its results dropping down as you type;
/// the full look, with suggestions and the footer, unless chosen.
pub fn compact(conn: &Connection) -> Result<bool> {
    Ok(db::get_setting(conn, LOOK_KEY)?.as_deref() == Some("compact"))
}

pub fn set_compact(conn: &Connection, on: bool) -> Result<()> {
    db::set_setting(conn, LOOK_KEY, if on { "compact" } else { "full" })
}

/// Whether "what was I doing at 3 pm" shows window titles; off until the person turns it on.
pub fn moment_titles(conn: &Connection) -> Result<bool> {
    Ok(db::get_setting(conn, MOMENT_TITLES_KEY)?.as_deref() == Some("1"))
}

pub fn set_moment_titles(conn: &Connection, on: bool) -> Result<()> {
    db::set_setting(conn, MOMENT_TITLES_KEY, if on { "1" } else { "0" })
}

/// Whether typing in the palette also looks for files; on unless turned off.
pub fn search_files(conn: &Connection) -> Result<bool> {
    Ok(db::get_setting(conn, SEARCH_FILES_KEY)?.as_deref() != Some("0"))
}

pub fn set_search_files(conn: &Connection, on: bool) -> Result<()> {
    db::set_setting(conn, SEARCH_FILES_KEY, if on { "1" } else { "0" })
}

/// Off unless asked for, so the shortcut can't steal keys mid-game.
pub fn over_fullscreen(conn: &Connection) -> Result<bool> {
    let on = db::get_setting(conn, OVER_FULLSCREEN_KEY)?.as_deref() == Some("1");
    OVER_FULLSCREEN.store(on, std::sync::atomic::Ordering::Relaxed);
    Ok(on)
}

pub fn set_over_fullscreen(conn: &Connection, on: bool) -> Result<()> {
    db::set_setting(conn, OVER_FULLSCREEN_KEY, if on { "1" } else { "0" })?;
    OVER_FULLSCREEN.store(on, std::sync::atomic::Ordering::Relaxed);
    Ok(())
}

/// Whether the shortcut may open the palette now: not over a game or full-screen app, unless
/// Settings says so.
pub fn shortcut_may_open() -> bool {
    OVER_FULLSCREEN.load(std::sync::atomic::Ordering::Relaxed) || !crate::platform::fullscreen_in_front()
}

/// Swaps the global shortcut. If the new one can't be had (another app holds it, or the system
/// doesn't know the keys), the old one stays and the reason comes back.
pub fn change_shortcut(app: &AppHandle, conn: &Connection, new: &str) -> std::result::Result<(), String> {
    let old = shortcut(conn).map_err(|e| e.to_string())?;
    if crate::ring::shortcut(conn).is_ok_and(|ring| ring.eq_ignore_ascii_case(new)) {
        return Err(format!("{new} opens the app ring."));
    }
    if crate::capture::shortcut(conn).is_ok_and(|keys| keys.eq_ignore_ascii_case(new)) {
        return Err(format!("{new} captures what you copied."));
    }
    if !crate::platform::desktop_palette_shortcut(new) {
        let keys = app.global_shortcut();
        let _ = keys.unregister(old.as_str());
        if let Err(e) = keys.register(new) {
            let _ = keys.register(old.as_str());
            return Err(format!("{new} can't be used: {e}. Another app may already use it."));
        }
    }
    db::set_setting(conn, SHORTCUT_KEY, new).map_err(|e| e.to_string())?;
    if let Some(item) = tauri::Manager::try_state::<crate::PaletteItem>(app) {
        let _ = item.0.set_accelerator(Some(new));
    }
    Ok(())
}

// ---------- what both palettes show ----------

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// `part` as a rounded percentage of `whole`.
pub fn percent(part: i64, whole: i64) -> i64 {
    if whole > 0 {
        (part * 100 + whole / 2) / whole
    } else {
        0
    }
}

/// What's known as the palette opens (apps, the focus session, today's apps and limits, what
/// can be asked about), and the footer's line about today.
pub fn context(app: &AppHandle, conn: &Connection, index: &Index, windows: Vec<search::WindowEntry>) -> (Context, String) {
    let now = now_ms();
    let today = Local::now().date_naive();
    let apps = apps(conn, index, now).unwrap_or_default();
    let rows = goals::rows_for(conn, today, now).unwrap_or_default();
    let glance = crate::analysis::glance(&rows);
    let over_limits = goals::load(conn)
        .map(|g| goals::progress(&g, &rows, &HashMap::new()))
        .unwrap_or_default()
        .into_iter()
        .filter(|p| p.kind != Kind::Productive && !p.met)
        .map(|p| (p.label.clone(), p.used_ms, p.target_ms))
        .collect();
    let footer = format!("{} today · {}% productive", fmt_dur(glance.active_ms), percent(glance.productive_ms, glance.active_ms));
    let subjects = cards::subjects(conn, &apps).unwrap_or_default();
    let older_subjects = cards::older_subjects(conn, &subjects, today);
    // Nothing is left waiting for a second Enter from the last time it was open.
    tauri::Manager::state::<crate::system::PendingPower>(app).clear();
    let ctx = Context {
        bookmarks: crate::bookmarks::all(),
        fallbacks: fallbacks(conn).unwrap_or_default(),
        today,
        apps,
        live: live(app, conn),
        today_apps: glance.top_apps,
        over_limits,
        suggestions: suggestions(conn).unwrap_or(true),
        compact: compact(conn).unwrap_or(false),
        search_files: search_files(conn).unwrap_or(true),
        switches: settings::read(app, conn),
        subjects,
        older_subjects,
        limits: cards::limits(conn),
        week_goals: week_goals(conn, today, now),
        block_lists: crate::lists::list(conn).unwrap_or_default().into_iter().map(|l| l.name).collect(),
        modes: crate::focus_modes::list(conn).unwrap_or_default(),
        custom: crate::custom_commands::list(conn).unwrap_or_default(),
        layouts: crate::snap::list(conn).unwrap_or_default(),
        emoji_uses: emoji::used(conn).unwrap_or_default(),
        calc_history: calc::history(conn).unwrap_or_default(),
        scripts: crate::scripts::folder(app).map(|d| crate::scripts::list(&d)).unwrap_or_default(),
        usual: crate::usual::usual(conn, Local::now().naive_local()).unwrap_or_default(),
        tasks: crate::tasks::list(conn, now, &crate::tasks::today()).unwrap_or_default().into_iter().filter(|t| t.done_ms.is_none()).collect(),
        day_first: crate::quick_add::day_first(),
        notes: crate::notebook::list(conn, "")
            .unwrap_or_default()
            .into_iter()
            .filter(|n| !crate::note_window::is_waiting(&n.id))
            .map(|n| search::NoteEntry { id: n.id, title: n.title, text: n.body.chars().take(4000).collect::<String>().to_lowercase() })
            .collect(),
        windows,
        can_close_windows: crate::platform::can_close_windows(),
        programs: crate::system::programs(&crate::platform::processes(), std::process::id()),
        agenda: crate::analysis::day_bounds(today)
            .and_then(|(_, end)| crate::calendar::between(conn, now, end).ok())
            .unwrap_or_default()
            .into_iter()
            .filter_map(|m| {
                let local = |ms: i64| Local.timestamp_millis_opt(ms).single().map(|t| t.naive_local());
                Some(search::MeetingNow { start: local(m.start_ms)?, end: local(m.end_ms)?, link: m.joinable().map(String::from), title: m.title })
            })
            .collect(),
        join: crate::calendar::busy_at(conn, now).ok().flatten().or_else(|| crate::calendar::next_after(conn, now).ok().flatten()).and_then(|m| {
            let local = |ms: i64| Local.timestamp_millis_opt(ms).single().map(|t| t.naive_local());
            Some(search::MeetingNow { start: local(m.start_ms)?, end: local(m.end_ms)?, link: m.joinable().map(String::from), title: m.title })
        }),
        next_meeting: crate::calendar::next_after(conn, now).ok().flatten().and_then(|m| {
            let at = Local.timestamp_millis_opt(m.start_ms).single()?.naive_local();
            Some((m.title, at, m.start_ms - now))
        }),
    };
    (ctx, footer)
}

/// The pins, then the copies made while Kairo ran that aren't pinned, newest first; None while
/// the history is off.
fn clips_now(app: &AppHandle, conn: &Connection, now: i64) -> Option<Vec<search::ClipNow>> {
    let copies = tauri::Manager::state::<crate::clipboard::Shared>(app).snapshot(now)?;
    let pins = crate::clipboard::pins(conn).unwrap_or_default();
    let mut all: Vec<search::ClipNow> = pins.iter().map(|p| search::ClipNow { text: p.text.clone(), age_ms: (now - p.at_ms).max(0), from: p.from.clone(), pinned: true, image: None }).collect();
    let mut copies: Vec<search::ClipNow> = copies.into_iter().filter(|(text, ..)| !pins.iter().any(|p| &p.text == text)).map(|(text, age_ms, from)| search::ClipNow { text, age_ms, from, pinned: false, image: None }).collect();
    // Images among the copies, by when they were copied.
    let shared = tauri::Manager::state::<crate::clipboard::Shared>(app);
    copies.extend(shared.pictures_now(now).unwrap_or_default().into_iter().map(|(id, w, h, age_ms, from)| search::ClipNow { text: String::new(), age_ms, from, pinned: false, image: Some((id, w, h)) }));
    copies.sort_by_key(|c| c.age_ms);
    all.extend(copies);
    Some(all)
}

/// How the things the palette's own commands change stand now: the focus session, tracking, the
/// quick timers, what's blocked and the theme. Read as the palette opens and again after a
/// command that leaves it open.
pub fn live(app: &AppHandle, conn: &Connection) -> search::Live {
    let now = now_ms();
    let local = |ms: i64| Local.timestamp_millis_opt(ms).single().map(|t| t.naive_local());
    search::Live {
        now: Local::now().naive_local(),
        session: focus::active(conn).ok().flatten().map(|a| search::SessionNow { label: a.label().map(str::to_string), left_ms: a.left_ms(now), paused: a.is_paused() }),
        cycle: crate::pomodoro::current(conn, now).ok().flatten().map(|c| search::CycleNow { round: c.round, rounds: c.rounds, on_break: c.on_break, left_ms: c.break_left_ms, waiting: c.waiting }),
        pending_power: tauri::Manager::state::<crate::system::PendingPower>(app).get(),
        clips: clips_now(app, conn, now),
        strict: crate::blocking::strict_now(conn).unwrap_or(false),
        tracking_paused: crate::is_paused(app).then(|| crate::paused_until(app).and_then(local)),
        blocked: crate::blocking::showing(app),
        timers: crate::timers::running(conn)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|t| Some(search::TimerNow { id: t.id, name: t.name(), left_ms: (t.ends_ms - now).max(0), ends: local(t.ends_ms)? }))
            .collect(),
        theme: crate::appearance::get(conn).unwrap_or_else(|_| "system".into()),
        favorites: app_rows::names(conn, app_rows::List::Favorites).unwrap_or_default(),
        hidden: app_rows::names(conn, app_rows::List::Hidden).unwrap_or_default(),
    }
}

/// The weekly goals as one line, like "7h 53m of 15h 00m productive · 3h 39m of 5h 00m
/// distracting · 6h of 10h Kairo"; None with none set.
fn week_goals(conn: &Connection, today: chrono::NaiveDate, now: i64) -> Option<String> {
    let week = goals::for_week(conn, crate::recap::week_start(today), now).ok()?;
    let parts: Vec<String> = week
        .items
        .iter()
        .map(|p| {
            let what = if p.is_project() { p.label.as_str() } else if p.kind == Kind::Productive { "productive" } else { "distracting" };
            let over = if p.kind != Kind::Productive && !p.met { ", over" } else { "" };
            format!("{} of {} {what}{over}", fmt_dur(p.used_ms), fmt_dur(p.target_ms))
        })
        .collect();
    (!parts.is_empty()).then(|| parts.join(" · "))
}

/// A stretch of a day, as shares of it from midnight.
#[derive(Serialize, Clone, Copy)]
pub struct Segment {
    pub from: f32,
    pub to: f32,
    pub category: Category,
}

/// How a day went, for the card above a selected day.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DayGlance {
    pub active_ms: i64,
    pub productive_pct: i64,
    pub focus_count: usize,
    pub focus_ms: i64,
    /// Tasks ticked off in Ledger that day.
    pub tasks_done: i64,
    pub segments: Vec<Segment>,
}

pub fn day_glance(conn: &Connection, day: NaiveDate) -> DayGlance {
    let now = now_ms();
    let rows = goals::rows_for(conn, day, now).unwrap_or_default();
    let glance = crate::analysis::glance(&rows);
    let (from, to) = crate::analysis::day_bounds(day).unwrap_or((0, 0));
    let blocks = focus::blocks(conn, from, to, now).unwrap_or_default();
    let share = |ms: i64| ((ms - from) as f32 / (to - from).max(1) as f32).clamp(0.0, 1.0);
    DayGlance {
        active_ms: glance.active_ms,
        productive_pct: percent(glance.productive_ms, glance.active_ms),
        focus_count: blocks.len(),
        focus_ms: blocks.iter().map(focus::Block::ms).sum(),
        tasks_done: crate::tasks::done_between(conn, from, to).unwrap_or(0),
        segments: glance.segments.iter().map(|&(s, e, category)| Segment { from: share(s), to: share(e), category }).collect(),
    }
}

/// Notes a calculator answer as it's taken, for the Calculator's history: the row's second line
/// is the sum as typed (with the rates' day after a "·" for money).
pub fn note_taken(conn: &Connection, item: &Item) {
    let Action::Copy(copied) = &item.action else { return };
    if item.section != "Calculator" {
        return;
    }
    let Some(sum) = item.sub.as_deref().map(|s| s.split(" · ").next().unwrap_or(s)) else { return };
    // Only a sum the calculator itself answers this way: not a time somewhere else, which shares
    // its section, and would be out of date by the time it was taken again.
    if calc::evaluate(sum).is_some_and(|a| &a.text == copied) {
        let _ = calc::remember(conn, sum, copied, now_ms());
    }
}

/// Does what an item says. A move to Kairo's window wants the palette out of the way first,
/// which is the caller's to do.
pub fn perform(app: &AppHandle, conn: &Connection, index: &Index, action: &Action) -> std::result::Result<(), String> {
    match action {
        Action::Launch(path) => launch(index, path),
        Action::Go(view, date) => {
            crate::open_main_at(app, view, *date);
            Ok(())
        }
        Action::Dashboard(tab) => {
            crate::show_dashboard(app, *tab);
            Ok(())
        }
        // Starting anew ends the running session, which strict mode only allows after its wait.
        Action::StartFocus(..) if crate::blocking::strict_now(conn).unwrap_or(false) => {
            Err("Strict mode is on: end the current session from Chrono's Focus page first.".into())
        }
        Action::Pomodoro(..) if crate::blocking::strict_now(conn).unwrap_or(false) => {
            Err("Strict mode is on: end the current session from Chrono's Focus page first.".into())
        }
        Action::RunMode(..) if crate::blocking::strict_now(conn).unwrap_or(false) => {
            Err("Strict mode is on: end the current session from Chrono's Focus page first.".into())
        }
        Action::RunMode(name, task) => {
            use tauri::Emitter;
            let mode = crate::focus_modes::find(conn, name).map_err(|e| e.to_string())?.ok_or_else(|| "That mode is gone.".to_string())?;
            let (apps, layout) = crate::focus_modes::start(conn, &mode, task.as_deref(), now_ms()).map_err(|e| e.to_string())?;
            let _ = app.emit("kairo:focus", ());
            // Ends the watch of a mode run before, whether or not this one has a layout.
            let run = crate::snap::claim();
            // Which windows were there before the apps open: those are placed at once.
            let placing = layout.map(|l| (l, crate::snap::open_now().into_iter().map(|w| w.0).collect::<Vec<_>>()));
            // Best effort: an app that can't be opened doesn't undo the session.
            for a in apps {
                let _ = launch(index, &a.path);
            }
            if let Some((layout, already_open)) = placing {
                after_hiding(move || crate::snap::watch(&layout, already_open, run));
            }
            Ok(())
        }
        Action::Control(control) => crate::system::control(*control),
        Action::PickColor => {
            let app = app.clone();
            after_hiding(move || pick_color(&app));
            Ok(())
        }
        Action::Power(power) | Action::PowerNow(power) => {
            tauri::Manager::state::<crate::system::PendingPower>(app).clear();
            crate::system::run(*power)
        }
        Action::ConfirmPower(power, typed) => {
            tauri::Manager::state::<crate::system::PendingPower>(app).set(*power, typed.clone());
            Ok(())
        }
        Action::CancelPower => {
            tauri::Manager::state::<crate::system::PendingPower>(app).clear();
            Ok(())
        }
        Action::Kill(name) => crate::system::kill_named(name).map(|_| ()),
        Action::PinClip(text, from) => crate::clipboard::pin(conn, text, from.as_deref(), now_ms()).map_err(|e| e.to_string()),
        Action::UnpinClip(text) => crate::clipboard::unpin(conn, text).map_err(|e| e.to_string()),
        Action::ClearClips => {
            tauri::Manager::state::<crate::clipboard::Shared>(app).clear();
            Ok(())
        }
        Action::Pomodoro(work, rest, label, task) => {
            use tauri::Emitter;
            crate::pomodoro::start(conn, *work, *rest, label.as_deref(), task.as_deref(), now_ms()).map_err(|e| e.to_string())?;
            let _ = app.emit("kairo:focus", ());
            Ok(())
        }
        Action::StartFocus(minutes, label, task) => focus::start_by_hand(conn, *minutes, label.as_deref(), task.as_deref(), now_ms()).map(|_| ()).map_err(|e| e.to_string()),
        Action::AddTask(text) => crate::commands::add_task_from(app, conn, text).map(|_| ()),
        Action::OpenLedger => {
            crate::show_ledger(app);
            Ok(())
        }
        Action::OpenPlan => {
            crate::show_ledger_at(app, "plan");
            Ok(())
        }
        Action::OpenReview => {
            crate::show_ledger_at(app, "review");
            Ok(())
        }
        Action::OpenRing => {
            crate::ring::toggle(app);
            Ok(())
        }
        // Said as a notification, which opens what was kept; nothing copied is said on its row.
        Action::Capture => {
            let text = crate::capture::read(app)?;
            let kept = crate::capture::keep(Some(app), conn, &text, now_ms())?;
            crate::capture::tell(app, &kept.title, &kept.body, Some(&kept.opens));
            Ok(())
        }
        Action::OpenNote(id) => {
            crate::show_ledger_at(app, &format!("note:{id}"));
            Ok(())
        }
        // A new note opens in the small window, ready to type, without bringing up Ledger.
        Action::NewNote(text) => {
            let note = crate::notebook::create(conn, text, now_ms()).map_err(|e| e.to_string())?;
            crate::note_window::changed(app, &note.id, "palette", false);
            crate::note_window::pop_out(app, Some(&note.id));
            Ok(())
        }
        Action::PopOutNote(id) => {
            crate::note_window::pop_out(app, id.as_deref());
            Ok(())
        }
        Action::Scan(query) => {
            crate::scan_window::open(app, query.as_deref());
            Ok(())
        }
        Action::SpeedTest => {
            crate::speedtest::open(app);
            Ok(())
        }
        Action::OpenUrl(url) if crate::platform::open_path(url) => Ok(()),
        Action::OpenUrl(_) => Err("Couldn't open your browser.".into()),
        // A window gone since the palette opened is no error: there's just nothing to do.
        Action::FocusWindow(id) => {
            crate::platform::activate_window(id);
            Ok(())
        }
        // A window still there after it was asked to close refused: Windows keeps an app from
        // closing one that runs as administrator.
        Action::CloseWindow(id) if crate::platform::close_window(id) || !crate::platform::window_exists(id) => Ok(()),
        Action::CloseWindow(_) => Err("That window didn't let Kairo close it. It may be running as administrator.".into()),
        Action::FinishTask(id) => {
            crate::commands::tick_task(conn, id, true)?;
            crate::commands::tasks_changed(app, conn).map(|_| ())
        }
        Action::FavoriteApp(name, on) => app_rows::set(conn, app_rows::List::Favorites, name, *on).map_err(|e| e.to_string()),
        Action::HideApp(name, on) => app_rows::set(conn, app_rows::List::Hidden, name, *on).map_err(|e| e.to_string()),
        Action::QuitApp(ids) if crate::platform::quit_windows(ids) == 0 => Ok(()),
        Action::QuitApp(_) => Err("It didn't let Kairo close it. It may be running as administrator.".into()),
        Action::CheckUpdates => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { crate::updater::check(&app, true).await });
            Ok(())
        }
        Action::CopyAnswer(subject, period, against) => {
            crate::clipboard::write(app, &cards::answer(conn, subject, *period, *against).text)
        }
        Action::Copy(text) => crate::clipboard::write(app, text),
        Action::Paste(text, window) => {
            crate::clipboard::write(app, text)?;
            paste_after_hiding(app, window.clone());
            Ok(())
        }
        Action::Snippet(template, window, paste) => {
            use tauri_plugin_clipboard_manager::ClipboardExt;
            let clipboard = app.clipboard().read_text().ok();
            let text = crate::custom_commands::expand(template, Local::now().naive_local(), clipboard.as_deref());
            crate::clipboard::write(app, &text)?;
            if *paste {
                paste_after_hiding(app, window.clone());
            }
            Ok(())
        }
        Action::Emoji(ch, window) => {
            let _ = emoji::note_use(conn, ch, now_ms());
            crate::clipboard::write(app, ch)?;
            paste_after_hiding(app, window.clone());
            Ok(())
        }
        Action::OpenScripts => {
            let dir = crate::scripts::ensure_folder(app).ok_or("Kairo couldn't make its scripts folder.")?;
            crate::platform::open_path(&dir.to_string_lossy()).then_some(()).ok_or_else(|| "Couldn't open the scripts folder.".into())
        }
        Action::RunScript(path, argument, window) => {
            let dir = crate::scripts::folder(app).ok_or("Kairo couldn't find its scripts folder.")?;
            // Only a script that is still in the folder, as it reads now.
            let script = crate::scripts::list(&dir).into_iter().find(|s| &s.path == path).ok_or("That script is gone from the scripts folder.")?;
            let (app, argument, window) = (app.clone(), argument.clone(), window.clone());
            std::thread::spawn(move || run_script(&app, &script, argument.as_deref(), window));
            Ok(())
        }
        Action::Remind(what, at_ms) => crate::commands::remind_task(app, conn, what, *at_ms),
        Action::PasteImage(id, window) => {
            crate::clipboard::write_picture(app, *id)?;
            paste_after_hiding(app, window.clone());
            Ok(())
        }
        Action::CopyImage(id) => crate::clipboard::write_picture(app, *id),
        Action::Snap(snap, id) => {
            // Said at once, while the palette can still show it.
            if let Some(why) = crate::platform::cant_move_windows() {
                return Err(why.into());
            }
            let (app, id, snap) = (app.clone(), id.clone(), *snap);
            after_hiding(move || {
                if let Err(e) = crate::snap::apply(&app, &id, snap) {
                    crate::blocking::notify(&app, "Couldn't move that window", &e);
                }
            });
            Ok(())
        }
        Action::SaveLayout(name) => {
            if let Some(why) = crate::platform::cant_move_windows() {
                return Err(why.into());
            }
            let count = crate::snap::save(conn, name, crate::snap::current()).map_err(|e| e.to_string())??;
            crate::blocking::notify(app, "Layout saved", &format!("“{}” keeps where {count} {} are. Type “layout {}” to put them back.", name.trim(), if count == 1 { "window" } else { "windows" }, name.trim()));
            Ok(())
        }
        Action::RestoreLayout(name) => {
            if let Some(why) = crate::platform::cant_move_windows() {
                return Err(why.into());
            }
            let layout = crate::snap::find(conn, name).map_err(|e| e.to_string())?.ok_or("That layout is gone.")?;
            let app = app.clone();
            after_hiding(move || match crate::snap::restore(&layout) {
                Ok(0) => crate::blocking::notify(&app, "Nothing to put back", &format!("None of the apps in “{}” are open.", layout.name)),
                Ok(_) => {}
                Err(e) => crate::blocking::notify(&app, "Couldn't put the layout back", &e),
            });
            Ok(())
        }
        Action::ExportTime | Action::Backup | Action::Restore => {
            with_file_dialog(app, action.clone());
            Ok(())
        }
        Action::OpenFile(path) if std::path::Path::new(path).exists() && crate::platform::open_path(path) => Ok(()),
        Action::OpenFile(_) => Err("Couldn't open it: it was moved or deleted.".into()),
        Action::RevealFile(path) if files::reveal(path) => Ok(()),
        Action::RevealFile(_) => Err("Couldn't show it in its folder.".into()),
        // The caller shows the new state by asking again, so the result is of no use here.
        Action::Toggle(switch) => settings::flip(app, conn, *switch).map(|_| ()),
        // Opens the window that has the setting and lands on its control.
        Action::Setting(control) => {
            match settings::entries().iter().find(|e| e.control == *control).map(|e| e.page) {
                Some(settings::Page::Kairo) => crate::show_dashboard(app, Some(&format!("settings#{control}"))),
                Some(settings::Page::Focus) => crate::open_main_to(app, "focus", None, Some(control)),
                _ => crate::open_main_to(app, "settings", None, Some(control)),
            }
            Ok(())
        }
        Action::Theme(mode) => crate::appearance::choose(app, conn, mode),
        // What was shown may be a moment old: strict mode may have come on since.
        Action::Session(search::SessionDo::End) if crate::blocking::strict_now(conn).unwrap_or(false) => {
            Err("Strict mode is on: end the session from Chrono's Focus page, where the wait counts down.".into())
        }
        Action::Session(what) => {
            use tauri::Emitter;
            let now = now_ms();
            match what {
                search::SessionDo::Pause => focus::pause(conn, now),
                search::SessionDo::Resume => focus::resume(conn, now),
                search::SessionDo::Extend(minutes) => focus::extend(conn, *minutes),
                search::SessionDo::End => focus::stop(conn, now),
                search::SessionDo::SkipBreak => crate::pomodoro::skip_break(conn, now).map(|_| ()),
            }
            .map_err(|e| e.to_string())?;
            // An open Focus page reads the session again now rather than at its next poll.
            let _ = app.emit("kairo:focus", ());
            Ok(())
        }
        Action::Allow(_) if crate::blocking::strict_now(conn).unwrap_or(false) => {
            crate::blocking::bring_forward(app);
            Err("Strict mode is on: allow it from the blocked window, where the wait counts down.".into())
        }
        Action::Allow(key) => {
            let state = tauri::Manager::state::<crate::AppState>(app);
            crate::blocking::allow(&state.allowances, key, now_ms());
            crate::blocking::close_window(app);
            Ok(())
        }
        Action::ShowBlocked => {
            crate::blocking::bring_forward(app);
            Ok(())
        }
        Action::StartTimer(minutes, label) => match crate::timers::start(conn, *minutes, label.as_deref(), now_ms()).map_err(|e| e.to_string())? {
            Some(_) => Ok(()),
            None => Err(format!("{} timers are running already. Cancel one first.", crate::timers::MAX_RUNNING)),
        },
        Action::CancelTimer(id) => crate::timers::cancel(conn, *id).map_err(|e| e.to_string()),
        Action::PauseTracking(minutes) => {
            crate::set_paused(app, true, minutes.map(|m| now_ms() + m as i64 * 60_000));
            Ok(())
        }
        Action::ResumeTracking => {
            crate::set_paused(app, false, None);
            Ok(())
        }
        // The palettes put themselves in the mode, or type the text, before it would get here.
        Action::EnterMode(_) | Action::Type(_) | Action::Nothing => Ok(()),
    }
}

/// How long the palette takes to be gone and the window before it to have the keyboard again.
const AFTER_HIDING: std::time::Duration = std::time::Duration::from_millis(150);

/// Runs `then` once the palette is out of the way: the caller hides it as `perform` returns.
fn after_hiding(then: impl FnOnce() + Send + 'static) {
    std::thread::spawn(move || {
        std::thread::sleep(AFTER_HIDING);
        then();
    });
}

/// Picks a colour from the screen and copies it as hex, saying so with its other forms. Windows
/// has no picker of its own, so a notification says to click.
fn pick_color(app: &AppHandle) {
    if cfg!(windows) {
        crate::blocking::notify(app, "Pick a colour", "Click anywhere on the screen. Right-click or Esc leaves it.");
    }
    let Some(rgb) = crate::platform::colorpick::pick(app) else { return };
    let hex = colors::hex(rgb);
    if crate::clipboard::write(app, &hex).is_ok() {
        crate::blocking::notify(app, &format!("Copied {hex}"), &format!("{} · {}", colors::rgb(rgb), colors::hsl(rgb)));
    }
}

/// Presses the system's paste keys for the window that was in front, once the palette is gone.
/// Where Kairo may not press keys (Wayland, a Mac without Accessibility), what was put on the
/// clipboard stays there and a notification says so.
fn paste_after_hiding(app: &AppHandle, window: Option<String>) {
    let app = app.clone();
    after_hiding(move || {
        // The keyboard goes back by itself to whatever had it, a dialog included, which the
        // palette's list of windows leaves out; keys pressed before then go nowhere, so that is
        // waited for. Only if it doesn't happen is the window that was in front asked forward.
        let ours = |front: &crate::platform::Foreground| std::env::current_exe().ok().is_some_and(|me| std::path::Path::new(&front.exe_path) == me);
        let back = || crate::platform::foreground().is_some_and(|f| !ours(&f));
        let mut waited = 0;
        while !back() && waited < 20 {
            std::thread::sleep(std::time::Duration::from_millis(25));
            waited += 1;
        }
        if !back() {
            if let Some(id) = window {
                crate::platform::activate_window(&id);
                for _ in 0..20 {
                    if crate::platform::in_front(&id) {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
            }
        }
        // A moment more for the window to take the keyboard as well as the front.
        std::thread::sleep(std::time::Duration::from_millis(100));
        if !crate::platform::paste() {
            let keys = if cfg!(target_os = "macos") { "Command+V" } else { "Ctrl+V" };
            crate::blocking::notify(&app, "Copied", &format!("Press {keys} to paste it."));
        }
    });
}

/// Runs a script and does with its output what the script says: a notification, the clipboard,
/// pasted, or nothing. A failure is always said.
fn run_script(app: &AppHandle, script: &crate::scripts::Script, argument: Option<&str>, window: Option<String>) {
    use crate::scripts::Output;
    match crate::scripts::run(script, argument) {
        Err(why) => crate::blocking::notify(app, &format!("{} didn't work", script.title), &why),
        Ok(out) => match script.output {
            Output::Silent => {}
            Output::Notify => crate::blocking::notify(app, &script.title, &if out.is_empty() { "Done.".to_string() } else { crate::scripts::first_lines(&out) }),
            Output::Copy if out.is_empty() => crate::blocking::notify(app, &script.title, "Done, with nothing to copy."),
            Output::Copy => {
                let _ = crate::clipboard::write(app, &out);
                crate::blocking::notify(app, &format!("{}: copied", script.title), &crate::scripts::first_lines(&out));
            }
            Output::Paste if out.is_empty() => {}
            Output::Paste => {
                if crate::clipboard::write(app, &out).is_ok() {
                    paste_after_hiding(app, window);
                }
            }
        },
    }
}

/// Runs a data action off the palette's thread, since it waits on a file dialog, and says how it
/// went in a notification. A restore restarts Kairo and says nothing.
fn with_file_dialog(app: &AppHandle, action: Action) {
    use tauri_plugin_notification::NotificationExt;
    let app = app.clone();
    std::thread::spawn(move || {
        let said = match action {
            Action::ExportTime => crate::commands::export_time_dialog(&app).map(|rows| rows.map(|n| format!("Saved {n} rows of tracked time."))),
            Action::Backup => crate::commands::backup_dialog(&app).map(|name| name.map(|n| format!("Saved {n}."))),
            Action::Restore => crate::commands::restore_dialog(&app).map(|_| None),
            _ => return,
        };
        let (title, body) = match said {
            Ok(Some(body)) => ("Kairo", body),
            Ok(None) => return,
            Err(e) => ("Couldn't do that", e),
        };
        if let Err(e) = app.notification().builder().title(title).body(&body).show() {
            eprintln!("palette: cannot notify: {e}");
        }
    });
}

// ---------- the web palette's side ----------

/// An item as the web palette draws it.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ItemView {
    title: String,
    /// Characters of the title to underline.
    at: Vec<usize>,
    sub: Option<String>,
    detail: Option<String>,
    icon: IconView,
    section: &'static str,
    /// Whether it has a card to show while it's selected (`palette_card`).
    preview: bool,
    /// For a card that waits for Enter: its second line once the card is showing. None for one
    /// shown as the row is selected.
    again: Option<String>,
    /// The label of what Ctrl+Enter does instead.
    second: Option<&'static str>,
    /// What Enter does, in a word ("Paste", "Open", "Run").
    verb: &'static str,
    /// Whether it only says something: drawn as a note, not chosen (`Item::is_note`).
    note: bool,
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum IconView {
    App { path: String },
    /// The kind is `file_kind` because `kind` already names the variant.
    File {
        path: String,
        #[serde(rename = "fileKind")]
        file_kind: &'static str,
    },
    Glyph { glyph: &'static str, tone: &'static str },
    /// A colour's swatch, as `#RRGGBB`.
    Swatch { color: String },
}

impl From<&Item> for ItemView {
    fn from(item: &Item) -> Self {
        let icon = match &item.icon {
            Icon::App(path) => IconView::App { path: path.clone() },
            Icon::File(path) => IconView::File { path: path.clone(), file_kind: files::file_kind(path) },
            Icon::Swatch(rgb) => IconView::Swatch { color: colors::hex(*rgb) },
            Icon::Glyph(glyph, tone) => IconView::Glyph {
                glyph: glyph_name(*glyph),
                tone: match tone {
                    Tone::Plain => "",
                    Tone::Accent => "accent",
                    Tone::Warm => "warm",
                },
            },
        };
        ItemView {
            title: item.title.clone(),
            at: item.at.clone(),
            sub: item.sub.clone(),
            detail: item.detail.clone(),
            icon,
            section: item.section,
            preview: item.preview.is_some(),
            again: item.preview.as_ref().filter(|p| p.on_enter()).map(|_| search::enter_again(item.sub.as_deref())),
            second: item.second.as_ref().map(|(_, label)| *label),
            verb: item.action.verb(),
            note: item.is_note(),
        }
    }
}

/// A glyph's name as the web palette draws it.
fn glyph_name(glyph: Glyph) -> &'static str {
    match glyph {
        Glyph::Focus => "focus",
        Glyph::Day => "day",
        Glyph::Chart => "chart",
        Glyph::Tag => "tag",
        Glyph::Settings => "settings",
        Glyph::Today => "today",
        Glyph::Alert => "alert",
        Glyph::Calc => "calc",
        Glyph::Search => "search",
        Glyph::Window => "window",
        Glyph::Smile => "smile",
        Glyph::Script => "script",
        Glyph::Link => "link",
        Glyph::Image => "image",
    }
}

/// The palette's mode as the web palette draws its bubble.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModeView {
    /// What to hand back with the next query (`mode::Mode::key`).
    key: String,
    name: &'static str,
    glyph: &'static str,
    /// The input's hint while the bubble is there.
    hint: String,
}

impl From<Mode> for ModeView {
    fn from(mode: Mode) -> Self {
        ModeView { key: mode.key(), name: mode.name(), glyph: glyph_name(mode.glyph()), hint: mode.hint() }
    }
}

/// Results for the web palette: rows, then (with nothing typed) recent apps as tiles and places
/// as chips. Items are numbered across all three, in that order.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Results {
    /// Which query these answer; running an item names it, so it's always one on screen.
    seq: u64,
    rows: Vec<ItemView>,
    tiles: Vec<ItemView>,
    chips: Vec<ItemView>,
    /// The mode these were found in, for the bubble; None for an ordinary search.
    mode: Option<ModeView>,
    /// What the input should now hold, when it changed: a short word typed at its start became
    /// the bubble, leaving what came after it.
    text: Option<String>,
}

impl Results {
    /// Says the input should now hold `text`.
    pub fn set_text(&mut self, text: &str) {
        self.text = Some(text.to_string());
    }

    /// Which query these answer.
    pub fn seq(&self) -> u64 {
        self.seq
    }

    /// The mode these were found in.
    pub fn mode(&self) -> Option<Mode> {
        self.mode.as_ref().and_then(|m| Mode::from_key(&m.key))
    }

    /// What was searched for: the text after the bubble, when a short word became one.
    pub fn text(&self) -> Option<&str> {
        self.text.as_deref()
    }
}

/// File rows found for the results numbered `seq`, sent to the web palette as `palette:files`:
/// after the rows shown, or with `replace` in their place (Files mode).
#[cfg(not(windows))]
#[derive(Serialize, Clone)]
pub struct FilesFound {
    pub seq: u64,
    pub rows: Vec<ItemView>,
    pub replace: bool,
}

/// What Files mode shows once the index answers for `query`: the files, or that there are none.
/// Either takes the place of its "Looking for files…" row.
pub fn files_mode_rows(query: &str, found: Vec<Item>) -> Vec<Item> {
    if found.is_empty() {
        vec![search::no_files_row(query)]
    } else {
        found
    }
}

#[derive(Default)]
struct SessionState {
    ctx: Option<Context>,
    items: Vec<Item>,
    seq: u64,
    /// What was typed for the results numbered `seq`, to ask again after a switch flips.
    query: String,
    /// The mode it was typed in.
    mode: Option<Mode>,
}

/// The web palette between keystrokes: what was known when it opened, and what it last showed.
#[derive(Default)]
pub struct Session(Mutex<SessionState>);

impl Session {
    /// Starts afresh. The numbering moves on, so files still coming for the last opening's
    /// query are dropped.
    pub fn open(&self, ctx: Context) {
        let mut s = self.0.lock().unwrap_or_else(|e| e.into_inner());
        s.ctx = Some(ctx);
        s.items.clear();
        s.query.clear();
        s.seq += 1;
    }

    /// Results for `query` typed in `mode`. With no mode, a short word and a space at its start
    /// ("gh ") puts the palette in that word's mode, and the results say so.
    pub fn query(&self, query: &str, mode: Option<Mode>) -> Results {
        match mode {
            None => match mode::shortcut(query) {
                Some((mode, rest)) => {
                    let mut results = self.answer(rest, Some(mode), None);
                    results.text = Some(rest.to_string());
                    results
                }
                None => self.answer(query, None, None),
            },
            Some(_) => self.answer(query, mode, None),
        }
    }

    /// The results for what was last typed, asked again after `switch` refused to flip: its row
    /// keeps its state and says why on its second line.
    pub fn refused(&self, switch: settings::Switch, why: &str) -> Results {
        let (query, mode) = self.last();
        self.answer(&query, mode, Some((switch, why)))
    }

    /// Results for `query`, numbered afresh, with a refused switch's reason on its row.
    fn answer(&self, query: &str, mode: Option<Mode>, refused: Option<(settings::Switch, &str)>) -> Results {
        let mut s = self.0.lock().unwrap_or_else(|e| e.into_inner());
        s.seq += 1;
        s.query = query.to_string();
        s.mode = mode;
        let (rows, tiles, chips) = match (&s.ctx, mode) {
            (None, _) => (Vec::new(), Vec::new(), Vec::new()),
            (Some(ctx), Some(mode)) => (search::search_in(ctx, mode, query), Vec::new(), Vec::new()),
            (Some(ctx), None) if query.trim().is_empty() => {
                let found = search::suggestions(ctx);
                (found.rows, found.tiles, found.chips)
            }
            (Some(ctx), None) => (search::search(ctx, query), Vec::new(), Vec::new()),
        };
        let mut rows = rows;
        if let Some((switch, why)) = refused {
            say_refused(&mut rows, switch, why);
        }
        let view = |items: &[Item]| items.iter().map(ItemView::from).collect();
        let results = Results { seq: s.seq, rows: view(&rows), tiles: view(&tiles), chips: view(&chips), mode: mode.map(ModeView::from), text: None };
        s.items = rows.into_iter().chain(tiles).chain(chips).collect();
        results
    }

    /// The item at `index` in the results numbered `seq`; None once newer ones replaced them.
    pub fn item(&self, seq: u64, index: usize) -> Option<Item> {
        let s = self.0.lock().unwrap_or_else(|e| e.into_inner());
        (s.seq == seq).then(|| s.items.get(index).cloned()).flatten()
    }

    /// What was typed for the latest results, and in which mode, to ask again after a switch
    /// flips.
    pub fn last(&self) -> (String, Option<Mode>) {
        let s = self.0.lock().unwrap_or_else(|e| e.into_inner());
        (s.query.clone(), s.mode)
    }

    /// Adds file rows after the rows of the results numbered `seq`, and returns how they're drawn.
    /// None once newer results replaced them, or when nothing is typed, since files would then
    /// land after the tiles and chips. Windows' own palette adds its files itself.
    /// In Files mode they take the place of the rows (`true`), as `files_mode_rows` says.
    #[cfg(any(not(windows), test))]
    pub fn add_files(&self, seq: u64, items: Vec<Item>) -> Option<(Vec<ItemView>, bool)> {
        let mut s = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if s.seq != seq || s.query.trim().is_empty() {
            return None;
        }
        if s.mode == Some(Mode::Files) {
            s.items = files_mode_rows(&s.query, items);
            return Some((s.items.iter().map(ItemView::from).collect(), true));
        }
        if items.is_empty() {
            return None;
        }
        let views = items.iter().map(ItemView::from).collect();
        s.items.extend(items);
        Some((views, false))
    }

    /// Whether files are searched for `query` typed in `mode`.
    pub fn wants_files(&self, query: &str, mode: Option<Mode>) -> bool {
        let s = self.0.lock().unwrap_or_else(|e| e.into_inner());
        s.ctx.as_ref().is_some_and(|c| wants_files(c, query, mode))
    }

    /// Records that a switch was flipped, so the next results show its new state, and turns on
    /// or off what the palette itself does by it.
    pub fn set_switch(&self, switch: settings::Switch, on: bool) {
        let mut s = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ctx) = s.ctx.as_mut() {
            set_switch(ctx, switch, on);
        }
    }

    /// Records how things stand after a command that acted in place, so the next results show
    /// it: the theme now in use, a session now paused.
    pub fn set_live(&self, live: search::Live) {
        let mut s = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ctx) = s.ctx.as_mut() {
            ctx.live = live;
        }
    }

    /// Whether `path` is an icon the palette is showing: an installed app's, the program of
    /// something it answers about or of an open window, or a file in its rows.
    pub fn shows_icon(&self, path: &str) -> bool {
        let s = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let shown = |c: &Context| c.subjects.iter().any(|sub| sub.icon.as_deref() == Some(path)) || c.windows.iter().any(|w| w.icon.as_deref() == Some(path));
        s.ctx.as_ref().is_some_and(shown) || shows_file(&s.items, path)
    }

    /// Whether `path` is a file in the palette's rows, whose icon isn't kept once it's drawn.
    pub fn shows_file(&self, path: &str) -> bool {
        shows_file(&self.0.lock().unwrap_or_else(|e| e.into_inner()).items, path)
    }
}

/// Whether `path` is a file among the items.
fn shows_file(items: &[Item], path: &str) -> bool {
    !path.is_empty() && items.iter().any(|i| matches!(&i.icon, Icon::File(p) if p == path))
}

/// Puts why a switch couldn't flip on its row's second line, in either palette; the row keeps
/// the state it shows.
pub fn say_refused(items: &mut [Item], switch: settings::Switch, why: &str) {
    for item in items.iter_mut().filter(|i| i.action == Action::Toggle(switch)) {
        item.sub = Some(why.to_string());
    }
}

/// Whether files are searched for `query` typed in `mode`, in either palette: the switch is on,
/// enough is typed, and the palette is in no mode or in Files mode.
pub fn wants_files(ctx: &Context, query: &str, mode: Option<Mode>) -> bool {
    matches!(mode, None | Some(Mode::Files)) && ctx.search_files && query.trim().chars().count() >= files::MIN_CHARS
}

/// How many file rows to look for in `mode`: more in Files mode, where they're all it shows.
pub fn files_wanted(mode: Option<Mode>) -> usize {
    if mode == Some(Mode::Files) {
        files::MODE_MAX_FILES
    } else {
        files::MAX_FILES
    }
}

/// Records in `ctx` that a switch was flipped, in either palette, so the next results show its new
/// state, and turns on or off what the palette itself does by it.
pub fn set_switch(ctx: &mut Context, switch: settings::Switch, on: bool) {
    if let Some(entry) = ctx.switches.iter_mut().find(|(sw, _)| *sw == switch) {
        entry.1 = on;
    }
    match switch {
        settings::Switch::SearchFiles => ctx.search_files = on,
        settings::Switch::Suggestions => ctx.suggestions = on,
        _ => {}
    }
}

// ---------- Linux ----------

#[cfg(not(any(windows, target_os = "macos")))]
mod linux {
    use std::path::{Path, PathBuf};

    /// Where desktop entries and icons live, most personal first (the XDG base directories).
    pub fn data_dirs() -> Vec<PathBuf> {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let own = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).filter(|p| p.is_absolute()).or_else(|| home.map(|h| h.join(".local/share")));
        let shared = std::env::var("XDG_DATA_DIRS").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "/usr/local/share:/usr/share".into());
        // Only absolute folders, as the spec says: an app is opened by its absolute path.
        let mut dirs: Vec<PathBuf> = own.into_iter().chain(shared.split(':').map(PathBuf::from).filter(|p| p.is_absolute())).collect();
        // Snap and Flatpak apps, where the session didn't add their folders.
        for extra in ["/var/lib/snapd/desktop", "/var/lib/flatpak/exports/share"] {
            if !dirs.iter().any(|d| d == Path::new(extra)) {
                dirs.push(extra.into());
            }
        }
        dirs
    }

    pub struct DesktopEntry {
        pub name: String,
        pub icon: Option<String>,
        /// The command it runs, with placeholders like %U for files.
        pub exec: Option<String>,
        /// The window class its windows have, when the app says.
        pub wm_class: Option<String>,
    }

    impl DesktopEntry {
        /// An app's entry, or None for one that isn't an app or asks not to be shown.
        pub fn parse(text: &str) -> Option<Self> {
            let mut in_entry = false;
            let (mut name, mut icon, mut app, mut shown) = (None, None, false, true);
            let (mut exec, mut wm_class) = (None, None);
            for line in text.lines().map(str::trim) {
                if line.starts_with('[') {
                    in_entry = line == "[Desktop Entry]";
                    continue;
                }
                let Some((key, value)) = line.split_once('=').filter(|_| in_entry) else { continue };
                match (key.trim(), value.trim()) {
                    ("Name", v) => name = Some(v.to_string()),
                    ("Icon", v) if !v.is_empty() => icon = Some(v.to_string()),
                    ("Exec", v) if !v.is_empty() => exec = Some(v.to_string()),
                    ("StartupWMClass", v) if !v.is_empty() => wm_class = Some(v.to_string()),
                    ("Type", v) => app = v == "Application",
                    ("NoDisplay" | "Hidden", "true") => shown = false,
                    _ => {}
                }
            }
            if !app || !shown {
                return None;
            }
            Some(DesktopEntry { name: name.filter(|n| !n.is_empty())?, icon, exec, wm_class })
        }
    }

    /// Which of `entries` (name, desktop entry file) runs the program at `program`, for its icon.
    /// Best is an entry whose command is that program, or that Steam made for the game; then one
    /// whose windows carry the program's name; then one whose command sits in the program's own
    /// folder, as Chrome's launcher script does, preferring a plain launcher over a web app's.
    pub fn entry_for_program(program: &str, entries: &[(String, String)]) -> Option<String> {
        use crate::classify::{exe_stem, game_name};
        let stem = exe_stem(program);
        let game = game_name(program);
        let real = std::fs::canonicalize(program).ok();
        let folder = real.as_deref().and_then(Path::parent).filter(|d| !is_bin_dir(d));
        let mut best: Option<(u8, &String)> = None;
        for (name, file) in entries {
            let Some(entry) = std::fs::read_to_string(file).ok().and_then(|text| DesktopEntry::parse(&text)) else { continue };
            let runs = entry.exec.as_deref().and_then(command);
            let score = if game.as_deref().is_some_and(|g| g.eq_ignore_ascii_case(name)) {
                4
            } else if game.is_some() {
                0
            } else if runs.as_ref().is_some_and(|(raw, real_cmd, _)| {
                real.as_ref() == Some(real_cmd) || [raw, real_cmd].iter().any(|p| exe_stem(&p.to_string_lossy()) == stem)
            }) {
                4
            } else if entry.wm_class.as_deref().is_some_and(|c| c.eq_ignore_ascii_case(&stem)) {
                3
            } else {
                match &runs {
                    Some((_, real_cmd, extra)) if folder.is_some() && real_cmd.parent() == folder => if *extra { 1 } else { 2 },
                    _ => 0,
                }
            };
            if score > best.map_or(0, |(s, _)| s) {
                best = Some((score, file));
            }
        }
        best.map(|(_, file)| file.clone())
    }

    /// The program a desktop entry's command runs, as written and with links followed, and
    /// whether the command adds arguments of its own beyond the file and URL placeholders.
    fn command(exec: &str) -> Option<(PathBuf, PathBuf, bool)> {
        let mut words = exec.split_whitespace().map(|w| w.trim_matches('"')).skip_while(|w| *w == "env" || w.contains('='));
        let program = words.next()?;
        let extra = words.any(|w| !w.starts_with('%'));
        let raw = if program.contains('/') {
            PathBuf::from(program)
        } else {
            std::env::split_paths(&std::env::var_os("PATH")?).map(|dir| dir.join(program)).find(|p| p.is_file())?
        };
        let real = std::fs::canonicalize(&raw).unwrap_or_else(|_| raw.clone());
        Some((raw, real, extra))
    }

    /// Folders full of unrelated programs, where sharing one says nothing.
    fn is_bin_dir(dir: &Path) -> bool {
        matches!(dir.to_str(), Some("/bin" | "/sbin" | "/usr/bin" | "/usr/sbin" | "/usr/local/bin" | "/usr/games" | "/snap/bin"))
    }

    /// A desktop entry's icon from the shared icon theme, which every Linux desktop has, or the
    /// older pixmaps folder: (media type, file contents).
    pub fn icon(entry: &str) -> Option<(&'static str, Vec<u8>)> {
        let icon = DesktopEntry::parse(&std::fs::read_to_string(entry).ok()?)?.icon?;
        let typed = |path: &Path| {
            let mime = match path.extension()?.to_str()? {
                "png" => "image/png",
                "svg" => "image/svg+xml",
                _ => return None,
            };
            Some((mime, std::fs::read(path).ok()?))
        };
        if icon.starts_with('/') {
            return typed(Path::new(&icon));
        }
        for dir in data_dirs() {
            for size in ["48x48", "64x64", "128x128", "256x256", "32x32", "scalable"] {
                for ext in ["png", "svg"] {
                    if let Some(found) = typed(&dir.join(format!("icons/hicolor/{size}/apps/{icon}.{ext}"))) {
                        return Some(found);
                    }
                }
            }
        }
        ["png", "svg"].iter().find_map(|ext| typed(&PathBuf::from(format!("/usr/share/pixmaps/{icon}.{ext}"))))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn desktop_entries_name_apps_and_skip_hidden_ones() {
            let app = DesktopEntry::parse("[Desktop Entry]\nType=Application\nName=Firefox\nName[de]=Firefox\nIcon=firefox\n\n[Desktop Action new]\nName=New Window").unwrap();
            assert_eq!((app.name.as_str(), app.icon.as_deref()), ("Firefox", Some("firefox")));
            assert!(DesktopEntry::parse("[Desktop Entry]\nType=Application\nName=Helper\nNoDisplay=true").is_none());
            assert!(DesktopEntry::parse("[Desktop Entry]\nType=Link\nName=Docs").is_none());
        }

        #[test]
        fn tracked_programs_find_their_desktop_entry() {
            let dir = std::env::temp_dir().join(format!("kairo-entries-{}", std::process::id()));
            let app = dir.join("opt/chat");
            std::fs::create_dir_all(&app).unwrap();
            for file in ["chat-bin", "launcher"] {
                std::fs::write(app.join(file), "").unwrap();
            }
            let entry = |file: &str, text: String| {
                let path = dir.join(file);
                std::fs::write(&path, format!("[Desktop Entry]\nType=Application\n{text}")).unwrap();
                path.display().to_string()
            };
            let launcher = app.join("launcher").display().to_string();
            let web_app = entry("web.desktop", format!("Name=Web app\nExec={launcher} --app-id=abc"));
            let chat = entry("chat.desktop", format!("Name=Chat\nExec=env A=1 \"{launcher}\" %U"));
            let game = entry("game.desktop", "Name=Hades\nExec=steam steam://rungameid/1145360".into());
            let entries: Vec<(String, String)> =
                [("Web app", &web_app), ("Chat", &chat), ("Hades", &game)].iter().map(|(n, f)| (n.to_string(), f.to_string())).collect();

            // The plain launcher in the program's folder wins over a web app's.
            assert_eq!(entry_for_program(&app.join("chat-bin").display().to_string(), &entries), Some(chat));
            let hades = "/home/me/.local/share/Steam/steamapps/common/Hades/Hades";
            assert_eq!(entry_for_program(hades, &entries), Some(game));
            assert_eq!(entry_for_program("/usr/bin/unknown", &entries), None);
            std::fs::remove_dir_all(dir).unwrap();
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_the_calculators_own_answers_join_its_history() {
        let conn = crate::db::open(std::path::Path::new(":memory:")).unwrap();
        let mut sum = Item::new("3.10686 mi", Icon::Glyph(Glyph::Calc, Tone::Accent), "Calculator", Action::Copy("3.10686 mi".into()));
        sum.sub = Some("5 km in mi".into());
        note_taken(&conn, &sum);
        // A time in another place shares the section but isn't a sum.
        let mut zone = Item::new("1:00 PM in Tokyo", Icon::Glyph(Glyph::Calc, Tone::Accent), "Calculator", Action::Copy("1:00 PM".into()));
        zone.sub = Some("JST · Mon 23 Nov".into());
        note_taken(&conn, &zone);
        assert_eq!(calc::history(&conn).unwrap(), vec![("5 km in mi".to_string(), "3.10686 mi".to_string())]);
    }

    use super::*;

    #[test]
    fn the_palette_stays_out_of_full_screen_apps_unless_asked() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        assert!(!over_fullscreen(&conn).unwrap());
        set_over_fullscreen(&conn, true).unwrap();
        assert!(over_fullscreen(&conn).unwrap());
        // Allowed over anything now, full-screen app or not.
        assert!(shortcut_may_open());
        set_over_fullscreen(&conn, false).unwrap();
        assert!(!over_fullscreen(&conn).unwrap());
    }

    #[test]
    fn the_app_list_is_kept_however_old_and_replaced_in_the_background() {
        let index = Index::default();
        let app = |name: &str| (name.to_string(), format!("C:/{name}.lnk"));
        assert_eq!(index.get_or_list(|| vec![app("Code")]), vec![app("Code")]);
        // Opening the palette never lists the apps again once it has them.
        assert_eq!(index.get_or_list(|| panic!("listed again")), vec![app("Code")]);
        index.replace(vec![app("Code"), app("Figma")]);
        assert_eq!(index.get_or_list(|| panic!("listed again")).len(), 2);
        assert!(index.knows("C:/Figma.lnk"));
        assert!(!index.knows("C:/Other.lnk"));
    }

    #[test]
    fn installed_apps_come_without_uninstallers_or_repeats() {
        let apps = installed_apps();
        // Windows and macOS always have some; a bare Linux build machine may have none.
        if cfg!(any(windows, target_os = "macos")) {
            assert!(!apps.is_empty());
        }
        assert!(apps.iter().all(|(name, _)| !name.to_lowercase().contains("uninstall")));
        let mut names: Vec<String> = apps.iter().map(|(n, _)| n.to_lowercase()).collect();
        let count = names.len();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), count, "names are unique");
    }

    #[test]
    fn only_listed_apps_can_be_launched() {
        let index = Index::default();
        assert!(launch(&index, r"C:\Windows\System32\cmd.exe").is_err());
    }

    fn ctx(today: NaiveDate) -> Context {
        Context {
            bookmarks: Default::default(),
            fallbacks: vec!["g".into()],
            today,
            apps: Vec::new(),
            live: search::Live::default(),
            today_apps: Vec::new(),
            over_limits: Vec::new(),
            suggestions: true,
            compact: false,
            search_files: true,
            switches: Vec::new(),
            subjects: Vec::new(),
            older_subjects: Vec::new(),
            limits: HashMap::new(),
            week_goals: None,
            block_lists: Vec::new(),
            modes: Vec::new(),
            custom: Vec::new(),
            layouts: Vec::new(),
            emoji_uses: Vec::new(),
            calc_history: Vec::new(),
            scripts: Vec::new(),
            usual: Vec::new(),
            tasks: Vec::new(),
            day_first: true,
            notes: Vec::new(),
            windows: Vec::new(),
            can_close_windows: false,
            next_meeting: None,
            join: None,
            agenda: Vec::new(),
            programs: Vec::new(),
        }
    }

    /// File rows for "bud", as the worker would hand them over.
    fn budget_files() -> Vec<Item> {
        let home = Path::new("/home/ana");
        files::rows("bud", home, vec![home.join("budget.xlsx"), home.join("budget.txt")])
    }

    #[test]
    fn results_number_items_for_running_them() {
        let session = Session::default();
        let today = NaiveDate::from_ymd_opt(2026, 10, 26).unwrap();
        session.open(ctx(today));
        let first = session.query("", None);
        assert!(!first.chips.is_empty());
        let second = session.query("yesterday", None);
        assert!(second.rows[0].preview);
        // An item from results that have been replaced isn't run.
        assert!(session.item(first.seq, 0).is_none());
        assert_eq!(session.item(second.seq, 0).map(|i| i.action), Some(Action::Go("today", Some(today.pred_opt().unwrap()))));
    }

    #[test]
    fn a_short_word_becomes_a_mode_and_a_mode_keeps_to_itself() {
        let session = Session::default();
        session.open(ctx(NaiveDate::from_ymd_opt(2026, 10, 26).unwrap()));
        // "gh " is GitHub's bubble, with what came after it left to search.
        let gh = session.query("gh tauri", None);
        assert_eq!((gh.mode(), gh.text()), (Some(Mode::Web(4)), Some("tauri")));
        assert_eq!(session.item(gh.seq, 0).map(|i| i.action), Some(Action::OpenUrl("https://github.com/search?q=tauri".into())));
        assert_eq!(session.last(), ("tauri".to_string(), Some(Mode::Web(4))));
        // In a mode, its rows alone, and files only in Files mode.
        let calc = session.query("2+2", Some(Mode::Calc));
        assert_eq!((calc.rows.len(), calc.mode(), calc.text()), (1, Some(Mode::Calc), None));
        assert!(!session.wants_files("budget", Some(Mode::Calc)));
        assert!(session.wants_files("budget", Some(Mode::Files)));
        assert_eq!((files_wanted(Some(Mode::Files)), files_wanted(None)), (files::MODE_MAX_FILES, files::MAX_FILES));
        // With no mode, nothing changes.
        assert_eq!(session.query("yesterday", None).mode(), None);
    }

    #[test]
    fn files_mode_says_it_is_looking_then_shows_the_files_or_that_there_are_none() {
        let session = Session::default();
        session.open(ctx(NaiveDate::from_ymd_opt(2026, 10, 26).unwrap()));
        let looking = session.query("budget", Some(Mode::Files));
        assert_eq!(session.item(looking.seq, 0).map(|i| i.title), Some(search::LOOKING_FOR_FILES.to_string()));
        // Found: the files take its place, numbered from the first row.
        let (views, replace) = session.add_files(looking.seq, budget_files()).expect("current");
        assert!(replace);
        assert_eq!(views.len(), budget_files().len());
        assert!(matches!(session.item(looking.seq, 0).map(|i| i.action), Some(Action::OpenFile(_))));
        // None found: it says so.
        let again = session.query("zzqx", Some(Mode::Files));
        let (views, _) = session.add_files(again.seq, Vec::new()).expect("an answer of none is shown");
        assert_eq!(views.len(), 1);
        assert_eq!(session.item(again.seq, 0).map(|i| i.title), Some("No files named “zzqx”".to_string()));
        // Out of Files mode, an empty answer changes nothing.
        let plain = session.query("bud", None);
        assert!(session.add_files(plain.seq, Vec::new()).is_none());
    }

    #[test]
    fn files_for_an_old_query_are_dropped() {
        let session = Session::default();
        session.open(ctx(NaiveDate::from_ymd_opt(2026, 10, 26).unwrap()));
        let first = session.query("bu", None);
        let second = session.query("bud", None);
        let shown = second.rows.len();
        let before: Vec<_> = (0..shown).map(|i| session.item(second.seq, i).map(|i| i.action)).collect();
        assert!(session.add_files(first.seq, budget_files()).is_none());
        // The current results are as they were, with nothing after them.
        let after: Vec<_> = (0..shown).map(|i| session.item(second.seq, i).map(|i| i.action)).collect();
        assert_eq!(before, after);
        assert!(session.item(second.seq, shown).is_none());
    }

    #[test]
    fn files_for_the_last_opening_are_dropped() {
        let session = Session::default();
        session.open(ctx(NaiveDate::from_ymd_opt(2026, 10, 26).unwrap()));
        let old = session.query("bud", None);
        session.open(ctx(NaiveDate::from_ymd_opt(2026, 10, 26).unwrap()));
        assert!(session.add_files(old.seq, budget_files()).is_none());
        assert_eq!(session.last().0, "");
    }

    #[test]
    fn files_join_the_end_of_the_rows() {
        let session = Session::default();
        session.open(ctx(NaiveDate::from_ymd_opt(2026, 10, 26).unwrap()));
        let results = session.query("bud", None);
        let files = budget_files();
        let first = files[0].clone();
        let (views, _) = session.add_files(results.seq, files).expect("current files are added");
        assert_eq!(views.len(), 2);
        assert_eq!(session.item(results.seq, results.rows.len()).map(|i| i.action), Some(first.action));
        // Their icons may be asked for now.
        let Icon::File(path) = &first.icon else { panic!("a file icon") };
        assert!(session.shows_icon(path));
    }

    #[test]
    fn files_never_follow_the_suggestions() {
        let session = Session::default();
        session.open(ctx(NaiveDate::from_ymd_opt(2026, 10, 26).unwrap()));
        let results = session.query("", None);
        assert!(session.add_files(results.seq, budget_files()).is_none());
    }

    #[test]
    fn files_are_wanted_for_two_letters_with_the_switch_on() {
        let session = Session::default();
        session.open(ctx(NaiveDate::from_ymd_opt(2026, 10, 26).unwrap()));
        assert!(!session.wants_files(" b ", None));
        assert!(session.wants_files("bu", None));
        session.set_switch(settings::Switch::SearchFiles, false);
        assert!(!session.wants_files("budget", None));
    }

    #[test]
    fn a_refused_flip_says_why_on_its_row_and_keeps_its_state() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        crate::blocking::set_setting(&conn, "strict", true).unwrap();
        focus::start_by_hand(&conn, 25, None, None, chrono::Utc::now().timestamp_millis()).unwrap();
        let session = Session::default();
        let mut c = ctx(NaiveDate::from_ymd_opt(2026, 10, 26).unwrap());
        c.switches = vec![(settings::Switch::Blocking, true)];
        session.open(c);
        let before = session.query("focus blocking", None);
        let why = settings::flip_stored(&conn, settings::Switch::Blocking).unwrap_err();
        assert_eq!(why, crate::blocking::STRICT_REFUSAL);
        let after = session.refused(settings::Switch::Blocking, &why);
        assert!(after.seq > before.seq);
        let at = after.rows.iter().position(|r| r.title == "Focus blocking").expect("the switch's row");
        assert_eq!(after.rows[at].sub.as_deref(), Some(why.as_str()));
        assert_eq!(after.rows[at].detail.as_deref(), Some("On"));
        assert_eq!(session.item(after.seq, at).and_then(|i| i.sub), Some(why.clone()));
        assert!(crate::blocking::settings(&conn).unwrap().enabled);
        // Asked again as usual, the row is back to naming its page.
        let again = session.query(&session.last().0, None);
        assert_eq!(again.rows[at].sub.as_deref(), Some("Chrono's Focus page"));
    }

    #[test]
    fn a_flipped_switch_shows_its_new_state_when_asked_again() {
        let session = Session::default();
        let mut c = ctx(NaiveDate::from_ymd_opt(2026, 10, 26).unwrap());
        c.switches = vec![(settings::Switch::Nudges, false)];
        session.open(c);
        session.query("focus nudges", None);
        let before = session.query(&session.last().0, None);
        session.set_switch(settings::Switch::Nudges, true);
        let after = session.query(&session.last().0, None);
        assert!(after.seq > before.seq);
        assert_ne!(serde_json::to_string(&before.rows).unwrap(), serde_json::to_string(&after.rows).unwrap());
    }

    #[test]
    fn a_store_app_window_is_named_from_its_title() {
        let w = crate::platform::OpenWindow { id: "1".into(), title: "Calculator".into(), pid: 9, path: Some(r"C:\Windows\System32\ApplicationFrameHost.exe".into()) };
        assert_eq!(window_entry(w).app, "Calculator");
    }
}
