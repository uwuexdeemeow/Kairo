//! Getting your data out and back in: tracked time as a spreadsheet, and everything as one backup
//! file that restores on any computer, Windows, Mac or Linux, since apps go by the same names on
//! each.

use std::io::Write;
use std::path::Path;

use chrono::{Local, TimeZone};
use rusqlite::{Connection, OpenFlags};

use crate::analysis;

/// What a restore brings back. Where programs live (`app_paths`) stays as it is on this computer.
const RESTORED: &[&str] = &["sessions", "categories", "settings", "privacy_rules", "limits", "focus_sessions", "focus_rules", "goal_alerts", "projects", "focus_schedule", "block_lists", "focus_modes", "custom_commands", "window_layouts", "emoji_uses", "pause_schedule", "week_notes", "tasks", "notebook", "note_pictures"];
/// Settings that belong to this computer rather than to you: the palette's keys differ between a
/// Mac and the rest, and each computer combining its time with others has its own id.
const LOCAL_SETTINGS: &[&str] = &[
    "palette_shortcut",
    "device_id",
    "sync_folder",
    "shown_computer",
    "choices_seeded",
    "sync_computers",
    "relay_group",
    "relay_key",
    "relay_synced_ms",
    "relay_error",
    "sync_seen",
    "sync_choices_written",
    "sync_about_written",
];

type Result<T> = std::result::Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Writes tracked time to `path` as CSV, one row per stretch in one app or site, oldest first,
/// in this computer's time zone. Returns how many rows.
pub fn export_csv(conn: &Connection, path: &Path) -> Result<usize> {
    let cats = analysis::category_map(conn).map_err(err)?;
    let mut stmt = conn
        // Moments under a second, as when passing through a window, aren't worth a row.
        .prepare("SELECT start_ms, end_ms, app, exe, site, title FROM sessions WHERE idle = 0 AND demo = 0 AND end_ms - start_ms >= 1000 ORDER BY start_ms")
        .map_err(err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, String>(5)?))
        })
        .map_err(err)?;
    let mut out = std::io::BufWriter::new(std::fs::File::create(path).map_err(err)?);
    // The byte-order mark tells Excel the file is UTF-8.
    out.write_all("\u{feff}date,start,end,minutes,app,site,category,title\r\n".as_bytes()).map_err(err)?;
    let mut count = 0;
    for row in rows {
        let (start, end, app, exe, site, title) = row.map_err(err)?;
        let (Some(from), Some(to)) = (Local.timestamp_millis_opt(start).single(), Local.timestamp_millis_opt(end).single()) else { continue };
        let category = analysis::resolve(&cats, &exe, site.as_deref()).as_str();
        let fields = [
            from.format("%Y-%m-%d").to_string(),
            from.format("%H:%M:%S").to_string(),
            to.format("%H:%M:%S").to_string(),
            format!("{:.2}", (end - start) as f64 / 60_000.0),
            app,
            site.unwrap_or_default(),
            category.to_string(),
            title,
        ];
        let line: Vec<String> = fields.iter().map(|f| csv_field(f)).collect();
        out.write_all(line.join(",").as_bytes()).map_err(err)?;
        out.write_all(b"\r\n").map_err(err)?;
        count += 1;
    }
    out.flush().map_err(err)?;
    Ok(count)
}

/// A value as a CSV field: quoted when it holds a comma, quote or line break, and kept from
/// reading as a formula when a spreadsheet opens it, since window titles can say anything.
fn csv_field(value: &str) -> String {
    let value = if value.starts_with(['=', '+', '-', '@']) && value.parse::<f64>().is_err() { format!("'{value}") } else { value.to_string() };
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value
    }
}

/// Saves everything to `path`: a consistent copy of Kairo's database, taken while it runs.
pub fn backup(conn: &Connection, path: &Path) -> Result<()> {
    // VACUUM INTO won't write over a file; the save dialog has already asked about replacing it.
    if path.exists() {
        std::fs::remove_file(path).map_err(err)?;
    }
    conn.execute("VACUUM INTO ?1", [path.to_string_lossy()]).map_err(err)?;
    // The relay group's key reads and writes the group's combined time, so it stays on this
    // computer: a backup copied to a shared drive or handed on mustn't carry it. Restores keep
    // this computer's own group anyway. Overwritten, so it isn't left in the file's free pages.
    let copy = Connection::open(path).map_err(err)?;
    // Pinned clipboard copies stay on this computer too: copied text can hold anything.
    copy.execute_batch("PRAGMA secure_delete = ON; DELETE FROM settings WHERE key IN ('relay_group', 'relay_key'); DELETE FROM clipboard_pins;").map_err(err)?;
    Ok(())
}

/// Replaces what's here with the backup at `from`, after saving what's here to `before`, so a
/// restore can be undone. Older backups lacking newer tables or columns bring back what they have.
pub fn restore(conn: &Connection, from: &Path, before: &Path) -> Result<()> {
    let is_kairo = Connection::open_with_flags(from, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .and_then(|backup| backup.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'")?.exists([]))
        .unwrap_or(false);
    if !is_kairo {
        return Err("That file isn't a Kairo backup.".into());
    }
    backup(conn, before)?;
    conn.execute("ATTACH DATABASE ?1 AS restored", [from.to_string_lossy()]).map_err(err)?;
    let result = copy_tables(conn);
    let _ = conn.execute("DETACH DATABASE restored", []);
    result
}

fn copy_tables(conn: &Connection) -> Result<()> {
    let tx = conn.unchecked_transaction().map_err(err)?;
    let keep_local = LOCAL_SETTINGS.iter().map(|k| format!("'{k}'")).collect::<Vec<_>>().join(", ");
    for table in RESTORED {
        let theirs = columns(&tx, "restored", table)?;
        if theirs.is_empty() {
            continue;
        }
        // A command's keys belong to this computer, like the palette's shortcut: they're kept as
        // they are here, by the command's name, and never taken from the backup.
        let local_keys = *table == "custom_commands" && columns(&tx, "main", table)?.iter().any(|c| c == "keys");
        let ours: Vec<(String, String)> = if local_keys {
            let mut stmt = tx.prepare("SELECT name, keys FROM main.custom_commands WHERE keys IS NOT NULL AND keys != ''").map_err(err)?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
            rows
        } else {
            Vec::new()
        };
        let shared: Vec<String> = columns(&tx, "main", table)?.into_iter().filter(|c| theirs.contains(c) && !(local_keys && c == "keys")).collect();
        let list = shared.join(", ");
        let only_yours = if *table == "settings" { format!(" WHERE key NOT IN ({keep_local})") } else { String::new() };
        tx.execute(&format!("DELETE FROM main.{table}{only_yours}"), []).map_err(err)?;
        tx.execute(&format!("INSERT INTO main.{table} ({list}) SELECT {list} FROM restored.{table}{only_yours}"), []).map_err(err)?;
        for (name, keys) in ours {
            tx.execute("UPDATE main.custom_commands SET keys = ?1 WHERE name = ?2 COLLATE NOCASE", rusqlite::params![keys, name]).map_err(err)?;
        }
    }
    tx.commit().map_err(err)
}

/// A table's column names in an attached database; empty when it has no such table.
fn columns(conn: &Connection, schema: &str, table: &str) -> Result<Vec<String>> {
    // Asked of the table-valued pragma alone, a table a backup lacks is an error, not no columns.
    let there = conn.prepare(&format!("SELECT 1 FROM {schema}.sqlite_master WHERE type = 'table' AND name = ?1")).map_err(err)?.exists([table]).map_err(err)?;
    if !there {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(&format!("SELECT name FROM {schema}.pragma_table_info('{table}')")).map_err(err)?;
    let names = stmt.query_map([], |r| r.get(0)).map_err(err)?.collect::<rusqlite::Result<_>>().map_err(err)?;
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn temp(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("kairo-{}-{name}", std::process::id()))
    }

    fn add(conn: &Connection, app: &str, start: i64) {
        let s = db::NewSession { app, exe: app, title: "=SUM(A1), \"quoted\"", site: None, start_ms: start, end_ms: start + 90_000, idle: false, demo: false };
        db::insert_session(conn, &s).unwrap();
    }

    #[test]
    fn a_backup_restores_everything_but_this_computers_own_settings() {
        let (saved, before, live_file) = (temp("saved.kairo"), temp("before.kairo"), temp("live.db"));
        let _ = std::fs::remove_file(&live_file);
        let live = db::open(&live_file).unwrap();
        add(&live, "code", 1_000_000);
        let essay = crate::tasks::add(&live, "Essay", 1).unwrap().unwrap();
        let plan = crate::notebook::create(&live, "# Plan", 1).unwrap();
        db::set_setting(&live, "palette_shortcut", "Ctrl+Space").unwrap();
        db::set_setting(&live, "palette_suggestions", "1").unwrap();
        backup(&live, &saved).unwrap();

        // Things change after the backup, then it's restored.
        add(&live, "discord", 2_000_000);
        crate::tasks::remove(&live, &essay.id).unwrap();
        crate::tasks::add(&live, "Local", 2).unwrap();
        crate::notebook::remove(&live, &plan.id, 3).unwrap();
        crate::notebook::create(&live, "# Local", 4).unwrap();
        db::set_setting(&live, "palette_shortcut", "Alt+Space").unwrap();
        db::set_setting(&live, "palette_suggestions", "0").unwrap();
        restore(&live, &saved, &before).unwrap();

        let apps: Vec<String> = live.prepare("SELECT app FROM sessions").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        assert_eq!(apps, ["code"]);
        let tasks: Vec<String> = crate::tasks::list(&live, 0, "").unwrap().into_iter().map(|t| t.id).collect();
        assert_eq!(tasks, [essay.id]);
        // Ledger's notes come back with its tasks.
        let notes: Vec<String> = crate::notebook::list(&live, "").unwrap().into_iter().map(|n| n.id).collect();
        assert_eq!(notes, [plan.id]);
        assert_eq!(db::get_setting(&live, "palette_suggestions").unwrap().as_deref(), Some("1"));
        assert_eq!(db::get_setting(&live, "palette_shortcut").unwrap().as_deref(), Some("Alt+Space"));
        // What was here is kept, so the restore can be undone.
        assert!(before.exists());
        assert!(restore(&live, &live_file.with_extension("missing"), &before).is_err());

        drop(live);
        for f in [saved, before, live_file] {
            let _ = std::fs::remove_file(f);
        }
    }

    #[test]
    fn pictures_come_back_and_a_backup_without_the_table_keeps_those_here() {
        let (saved, old, before, live_file) = (temp("saved-pic.kairo"), temp("old-pic.kairo"), temp("before-pic.kairo"), temp("live-pic.db"));
        let _ = std::fs::remove_file(&live_file);
        let live = db::open(&live_file).unwrap();
        let png: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1];
        let gif: &[u8] = b"GIF89a-here";
        let kept = crate::note_pictures::add(&live, png, 1).unwrap();
        backup(&live, &saved).unwrap();
        // A backup from before pictures were kept.
        backup(&live, &old).unwrap();
        Connection::open(&old).unwrap().execute_batch("DROP TABLE note_pictures").unwrap();

        crate::note_pictures::add(&live, gif, 2).unwrap();
        let local = crate::note_pictures::id_for(gif);
        restore(&live, &saved, &before).unwrap();
        assert!(crate::note_pictures::get(&live, &kept).unwrap().is_some());
        assert!(crate::note_pictures::get(&live, &local).unwrap().is_none());

        crate::note_pictures::add(&live, gif, 3).unwrap();
        restore(&live, &old, &before).unwrap();
        assert!(crate::note_pictures::get(&live, &kept).unwrap().is_some());
        assert!(crate::note_pictures::get(&live, &local).unwrap().is_some());
        drop(live);
        for f in [saved, old, before, live_file] {
            let _ = std::fs::remove_file(f);
        }
    }

    #[test]
    fn restore_keeps_this_computers_group() {
        let (saved, before, live_file) = (temp("saved-g.kairo"), temp("before-g.kairo"), temp("live-g.db"));
        let _ = std::fs::remove_file(&live_file);
        let live = db::open(&live_file).unwrap();
        // A backup taken in another group (or none) never moves this computer.
        let theirs = crate::sync::relay::new_group();
        crate::sync::relay::set_group(&live, Some(&theirs)).unwrap();
        db::set_setting(&live, "relay_synced_ms", "1").unwrap();
        backup(&live, &saved).unwrap();
        let mine = crate::sync::relay::new_group();
        crate::sync::relay::set_group(&live, Some(&mine)).unwrap();
        db::set_setting(&live, "relay_synced_ms", "2").unwrap();
        db::set_setting(&live, "relay_error", "unlinked").unwrap();
        restore(&live, &saved, &before).unwrap();
        assert_eq!(crate::sync::relay::group(&live).unwrap(), Some(mine));
        assert_eq!(db::get_setting(&live, "relay_synced_ms").unwrap().as_deref(), Some("2"));
        assert_eq!(db::get_setting(&live, "relay_error").unwrap().as_deref(), Some("unlinked"));
        drop(live);
        for f in [saved, before, live_file] {
            let _ = std::fs::remove_file(f);
        }
    }

    #[test]
    fn a_backup_never_holds_the_relay_groups_key() {
        let (live_file, saved) = (temp("live-k.db"), temp("saved-k.kairo"));
        let _ = std::fs::remove_file(&live_file);
        let live = db::open(&live_file).unwrap();
        let group = crate::sync::relay::new_group();
        crate::sync::relay::set_group(&live, Some(&group)).unwrap();
        backup(&live, &saved).unwrap();
        let copy = Connection::open(&saved).unwrap();
        let kept: Vec<String> = copy.prepare("SELECT key FROM settings WHERE key LIKE 'relay_%' AND value != ''").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        assert!(kept.is_empty(), "{kept:?}");
        // Not even in the file's free pages.
        let bytes = std::fs::read(&saved).unwrap();
        let key = db::get_setting(&live, "relay_key").unwrap().unwrap();
        assert!(!bytes.windows(key.len()).any(|w| w == key.as_bytes()));
        // This computer keeps its own.
        assert_eq!(crate::sync::relay::group(&live).unwrap(), Some(group));
        drop(copy);
        let _ = std::fs::remove_file(saved);
        let _ = std::fs::remove_file(live_file);
    }

    #[test]
    fn a_restore_keeps_this_computers_command_keys_and_never_takes_the_backups() {
        let (saved, before, live_file) = (temp("saved-ck.kairo"), temp("before-ck.kairo"), temp("live-ck.db"));
        let _ = std::fs::remove_file(&live_file);
        let live = db::open(&live_file).unwrap();
        crate::custom_commands::save(&live, None, "sig", crate::custom_commands::Kind::Text, "Best").unwrap().unwrap();
        crate::custom_commands::save(&live, None, "gh", crate::custom_commands::Kind::Link, "github.com").unwrap().unwrap();
        crate::custom_commands::set_keys_saved(&live, "sig", "Cmd+Alt+S").unwrap();
        backup(&live, &saved).unwrap();
        // Here, sig has other keys and gh has some of its own.
        crate::custom_commands::set_keys_saved(&live, "sig", "Ctrl+Alt+S").unwrap();
        crate::custom_commands::set_keys_saved(&live, "gh", "Ctrl+Alt+G").unwrap();
        restore(&live, &saved, &before).unwrap();
        let keys: Vec<(String, Option<String>)> = crate::custom_commands::list(&live).unwrap().into_iter().map(|c| (c.name, c.keys)).collect();
        assert_eq!(keys, vec![("sig".to_string(), Some("Ctrl+Alt+S".to_string())), ("gh".to_string(), Some("Ctrl+Alt+G".to_string()))]);
        for f in [saved, before, live_file] {
            let _ = std::fs::remove_file(f);
        }
    }

    #[test]
    fn a_backup_never_holds_pinned_copies_and_this_computer_keeps_them() {
        let (live_file, saved) = (temp("live-p.db"), temp("saved-p.kairo"));
        let _ = std::fs::remove_file(&live_file);
        let live = db::open(&live_file).unwrap();
        crate::clipboard::pin(&live, "IBAN DE89 3704 0044 0532 0130 00", None, 1).unwrap();
        backup(&live, &saved).unwrap();
        let bytes = std::fs::read(&saved).unwrap();
        assert!(!bytes.windows(9).any(|w| w == b"DE89 3704"));
        assert_eq!(crate::clipboard::pins(&live).unwrap().len(), 1);
        let _ = std::fs::remove_file(saved);
        let _ = std::fs::remove_file(live_file);
    }

    #[test]
    fn exported_time_reads_safely_in_a_spreadsheet() {
        let conn = db::open(Path::new(":memory:")).unwrap();
        add(&conn, "code", 1_000_000);
        let path = temp("time.csv");
        assert_eq!(export_csv(&conn, &path).unwrap(), 1);
        let text = std::fs::read_to_string(&path).unwrap();
        let row = text.lines().nth(1).unwrap();
        assert!(row.contains(",1.50,code,,"), "{row}");
        assert!(row.ends_with(r#""'=SUM(A1), ""quoted""""#), "{row}");
        let _ = std::fs::remove_file(path);
    }
}
