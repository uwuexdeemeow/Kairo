//! The pictures in Ledger's notes, kept by their content so the same one is stored once. A note
//! refers to one as `![name](picture:<id>)`; one no note refers to is deleted after 30 days.

use std::collections::HashSet;
use std::sync::atomic::{AtomicI64, Ordering};

use rusqlite::{params, Connection, OptionalExtension};

/// A picture is kept whole up to this size; the page shrinks larger ones before they get here.
pub const MAX_BYTES: usize = 512_000;
/// How long a picture no note refers to is kept: long enough for undo, conflicted copies and a
/// note that arrives late.
const UNUSED_MS: i64 = 30 * 24 * 60 * 60 * 1000;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const MARK: &str = "](picture:";

pub struct Picture {
    pub mime: String,
    pub bytes: Vec<u8>,
    /// Kept from the relay for want of room there (set by syncing).
    pub held: bool,
}

/// The type of a picture Kairo accepts, told by its first bytes; None for anything else.
pub fn kind_of(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// A picture's id: 16 hex digits of the SHA-256 of its bytes.
pub fn id_for(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes)[..8].iter().map(|b| format!("{b:02x}")).collect()
}

/// Keeps a picture, once however often it's added; its id.
pub fn add(conn: &Connection, bytes: &[u8], now: i64) -> Result<String, String> {
    if bytes.len() > MAX_BYTES {
        return Err("That picture is too big to keep.".into());
    }
    let mime = kind_of(bytes).ok_or("Only PNG, JPEG, GIF and WebP pictures can be added.")?;
    let id = id_for(bytes);
    // Its days begin at the first sweep that finds no note using it. One added again keeps its
    // place but is wanted again, so the days stop: the owner just put it in a note.
    conn.execute(
        "INSERT INTO note_pictures (id, mime, bytes, added_ms) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET unused_ms = NULL",
        params![id, mime, bytes, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(id)
}

pub fn get(conn: &Connection, id: &str) -> rusqlite::Result<Option<Picture>> {
    conn.query_row("SELECT mime, bytes, held FROM note_pictures WHERE id = ?1", [id], |r| Ok(Picture { mime: r.get(0)?, bytes: r.get(1)?, held: r.get(2)? })).optional()
}

/// The ids of the pictures the notes refer to; deleted notes don't count.
pub fn referenced(conn: &Connection) -> rusqlite::Result<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT body FROM notebook WHERE deleted = 0 AND body LIKE '%](picture:%'")?;
    let bodies = stmt.query_map([], |r| r.get::<_, String>(0))?;
    let mut ids = HashSet::new();
    for body in bodies {
        for part in body?.split(MARK).skip(1) {
            if let Some(id) = part.get(..16).filter(|id| id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))) {
                ids.insert(id.to_string());
            }
        }
    }
    Ok(ids)
}

/// Notes the moment a picture stopped being used, clears it when one is used again, and deletes
/// those unused for 30 days; the ids deleted.
pub fn sweep(conn: &Connection, now: i64) -> rusqlite::Result<Vec<String>> {
    let used = referenced(conn)?;
    let mut stmt = conn.prepare("SELECT id, unused_ms FROM note_pictures")?;
    let all = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut gone = Vec::new();
    for (id, unused) in all {
        match (used.contains(&id), unused) {
            (true, Some(_)) => {
                conn.execute("UPDATE note_pictures SET unused_ms = NULL WHERE id = ?1", [&id])?;
            }
            (true, None) => {}
            (false, None) => {
                conn.execute("UPDATE note_pictures SET unused_ms = ?2 WHERE id = ?1", params![id, now])?;
            }
            (false, Some(since)) if now - since >= UNUSED_MS => {
                conn.execute("DELETE FROM note_pictures WHERE id = ?1", [&id])?;
                gone.push(id);
            }
            (false, Some(_)) => {}
        }
    }
    Ok(gone)
}

/// The file a picture is shared in: `picture-<id>`, its raw bytes.
const FILE: &str = "picture-";

fn is_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn file_name(id: &str) -> String {
    format!("{FILE}{id}")
}

/// The id a file name holds, when it is a picture's.
fn id_of(name: &str) -> Option<&str> {
    name.strip_prefix(FILE).filter(|id| is_id(id))
}

/// A picture as shown to the page. Its type is told from its bytes now, not read from what was
/// stored, so a row that was damaged or altered can't make the page treat bytes as something else;
/// bytes that aren't a picture of a kind Kairo accepts are not shown at all.
pub fn for_page(conn: &Connection, id: &str) -> rusqlite::Result<Option<Picture>> {
    Ok(get(conn, id)?.and_then(|p| Some(Picture { mime: kind_of(&p.bytes)?.to_string(), ..p })))
}

/// What is kept of each picture: (id, size, added time, held).
type Kept = std::collections::HashMap<String, (u64, i64, bool)>;

fn kept(conn: &Connection) -> rusqlite::Result<Kept> {
    let mut stmt = conn.prepare("SELECT id, length(bytes), added_ms, held FROM note_pictures")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, (r.get::<_, i64>(1)? as u64, r.get::<_, i64>(2)?, r.get::<_, bool>(3)?))))?;
    rows.collect()
}

fn set_held(conn: &Connection, id: &str, held: bool) -> rusqlite::Result<()> {
    conn.execute("UPDATE note_pictures SET held = ?2 WHERE id = ?1", params![id, held])?;
    Ok(())
}

/// One round of sharing pictures. The group keeps one copy of each: the file `picture-<id>`, put
/// up by a computer holding it when no computer lists it. A computer takes only the pictures its
/// notes refer to. True when a picture came in or one's `held` changed. Anything received is
/// checked before it is kept; a file that doesn't pass, or can't be read yet, is tried again next
/// round, and so is an upload that fails (its error is returned, after the rest).
pub fn sync(conn: &Connection, store: &dyn crate::sync::store::Store, listing: &crate::sync::store::Listing, me: &str, now: i64) -> Result<bool, String> {
    use std::collections::BTreeMap;
    let err = |e: rusqlite::Error| e.to_string();
    sweep(conn, now).map_err(err)?;
    let used = referenced(conn).map_err(err)?;
    let mut have = kept(conn).map_err(err)?;
    // Who lists each picture, this computer included.
    let mut listed: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for (computer, files) in listing {
        for id in files.keys().filter_map(|n| id_of(n)) {
            listed.entry(id).or_default().push(computer);
        }
    }
    let mut changed = false;

    // Those a note refers to that aren't here: from whoever lists them, after a check.
    let missing: Vec<&String> = used.iter().filter(|id| !have.contains_key(*id)).collect();
    for id in missing {
        // This computer's own file last: it is the way back after a restore dropped the picture
        // here, and the bytes are checked like any other's.
        let mut from: Vec<&str> = listed.get(id.as_str()).cloned().unwrap_or_default();
        from.sort_by_key(|c| *c == me);
        for computer in from {
            match store.get(computer, &file_name(id)) {
                Ok(bytes) if bytes.len() <= MAX_BYTES && kind_of(&bytes).is_some() && id_for(&bytes) == *id => {
                    add(conn, &bytes, now)?;
                    have.insert(id.clone(), (bytes.len() as u64, now, false));
                    changed = true;
                    break;
                }
                // Not whole yet, or not the picture it names: left, and read again when it changes.
                Ok(_) => {}
                Err(e) if e == crate::sync::relay::GONE => return Err(e),
                Err(_) => {}
            }
        }
    }

    // A picture some computer lists is no longer held back.
    for (id, (_, _, held)) in have.iter_mut().filter(|(id, (_, _, held))| *held && listed.contains_key(id.as_str())) {
        set_held(conn, id, false).map_err(err)?;
        *held = false;
        changed = true;
    }

    // Those a note refers to that no computer lists, the oldest added first, while they fit.
    let room = store.picture_room();
    // One listed but not held here is counted at the most a picture can be: too much only holds
    // pictures back, too little would fill the room kept for text and time.
    // A file of this computer's own that is going (its picture was swept) takes no room.
    let mut taken: u64 = listed
        .iter()
        .map(|(id, who)| match have.get(*id) {
            Some((size, _, _)) => *size,
            None if who.iter().all(|c| *c == me) => 0,
            None => MAX_BYTES as u64,
        })
        .sum();
    let mut wanted: Vec<(&String, (u64, i64, bool))> = used.iter().filter(|id| !listed.contains_key(id.as_str())).filter_map(|id| Some((id, *have.get(id)?))).collect();
    wanted.sort_by_key(|(id, (_, added, _))| (*added, (*id).clone()));
    let mut failed = Ok(());
    // The relay said it is full: the rest of this round's pictures stay on this computer, and
    // none is sent only to be refused again.
    let mut full = false;
    for (id, (size, _, held)) in wanted {
        let refused = TOO_BIG_FOR_RELAY.lock().unwrap_or_else(|e| e.into_inner()).contains(id.as_str());
        if refused && held {
            continue;
        }
        if full || refused || room.is_some_and(|room| taken + size > room) {
            if !held {
                set_held(conn, id, true).map_err(err)?;
                changed = true;
            }
            continue;
        }
        let Some(picture) = get(conn, id).map_err(err)? else { continue };
        match store.put(&file_name(id), &picture.bytes) {
            Ok(()) => {
                taken += size;
                if held {
                    set_held(conn, id, false).map_err(err)?;
                    changed = true;
                }
            }
            Err(e) if e == crate::sync::relay::GONE || e == crate::sync::relay::LEFT => return Err(e),
            Err(e) => {
                // Full or too big won't change by asking again: the picture is held, so its
                // note says it is on this computer only.
                let is_full = e.contains(crate::sync::relay::FULL);
                if is_full || e.contains(crate::sync::relay::TOO_BIG) {
                    if is_full {
                        full = true;
                    } else {
                        TOO_BIG_FOR_RELAY.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone());
                    }
                    if !held {
                        set_held(conn, id, true).map_err(err)?;
                        changed = true;
                    }
                }
                if failed.is_ok() {
                    failed = Err(e);
                }
            }
        }
    }

    // This computer's files that aren't wanted: one a computer with a smaller id lists too, or
    // one whose picture is gone from here.
    for id in listing.get(me).into_iter().flat_map(|files| files.keys()).filter_map(|n| id_of(n)) {
        if (!have.contains_key(id) && !used.contains(id)) || listed.get(id).is_some_and(|who| who.iter().any(|c| *c < me)) {
            let _ = store.delete(&file_name(id));
        }
    }
    failed.map(|()| changed)
}

/// Pictures the relay refused as too big, until Kairo restarts: each is held, not sent again.
static TOO_BIG_FOR_RELAY: std::sync::Mutex<std::collections::BTreeSet<String>> = std::sync::Mutex::new(std::collections::BTreeSet::new());

static LAST_SWEEP: AtomicI64 = AtomicI64::new(0);

/// `sweep`, at most once a day for as long as Kairo runs.
pub fn sweep_daily(conn: &Connection, now: i64) {
    let last = LAST_SWEEP.load(Ordering::Relaxed);
    if last != 0 && now - last < DAY_MS {
        return;
    }
    LAST_SWEEP.store(now, Ordering::Relaxed);
    let _ = sweep(conn, now);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use std::path::Path;

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];

    fn conn() -> Connection {
        db::open(Path::new(":memory:")).unwrap()
    }

    fn count(c: &Connection) -> i64 {
        c.query_row("SELECT COUNT(*) FROM note_pictures", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn kinds_are_told_by_their_first_bytes() {
        assert_eq!(kind_of(PNG), Some("image/png"));
        assert_eq!(kind_of(&[0xff, 0xd8, 0xff, 0xe0, 0]), Some("image/jpeg"));
        assert_eq!(kind_of(b"GIF89a.."), Some("image/gif"));
        assert_eq!(kind_of(b"GIF87a.."), Some("image/gif"));
        assert_eq!(kind_of(b"RIFF\x10\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(kind_of(b"<svg xmlns=''></svg>"), None);
        assert_eq!(kind_of(b"RIFF\x10\0\0\0WAVEfmt "), None);
        assert_eq!(kind_of(b""), None);
    }

    #[test]
    fn the_same_picture_is_stored_once() {
        let c = conn();
        let a = add(&c, PNG, 1).unwrap();
        let b = add(&c, PNG, 2).unwrap();
        assert_eq!(a, b);
        assert_eq!(a.len(), 16);
        assert!(a.chars().all(|ch| ch.is_ascii_hexdigit()));
        assert_eq!(a, id_for(PNG));
        assert_eq!(count(&c), 1);
        let got = get(&c, &a).unwrap().unwrap();
        assert_eq!((got.mime.as_str(), got.bytes.as_slice(), got.held), ("image/png", PNG, false));
        assert!(get(&c, "0123456789abcdef").unwrap().is_none());
    }

    #[test]
    fn too_big_a_picture_is_refused() {
        let c = conn();
        let mut big = PNG.to_vec();
        big.resize(MAX_BYTES, 0);
        assert!(add(&c, &big, 1).is_ok());
        big.push(0);
        assert!(add(&c, &big, 1).is_err());
        assert!(add(&c, b"<svg/>", 1).is_err());
        assert_eq!(count(&c), 1);
    }

    #[test]
    fn an_unused_picture_goes_after_30_days() {
        let c = conn();
        let id = add(&c, PNG, 0).unwrap();
        assert!(sweep(&c, 1_000).unwrap().is_empty());
        assert!(sweep(&c, 1_000 + UNUSED_MS - 1).unwrap().is_empty());
        assert_eq!(count(&c), 1);
        assert_eq!(sweep(&c, 1_000 + UNUSED_MS).unwrap(), [id]);
        assert_eq!(count(&c), 0);
    }

    #[test]
    fn a_picture_used_again_starts_its_days_afresh() {
        let c = conn();
        let id = add(&c, PNG, 0).unwrap();
        sweep(&c, 1_000).unwrap();
        let note = crate::notebook::create(&c, &format!("![a](picture:{id})"), 2_000).unwrap();
        assert_eq!(referenced(&c).unwrap(), HashSet::from([id.clone()]));
        // Used when swept, so the clock is cleared, however long it had run.
        assert!(sweep(&c, UNUSED_MS * 2).unwrap().is_empty());
        crate::notebook::remove(&c, &note.id, UNUSED_MS * 2 + 1).unwrap();
        assert!(sweep(&c, UNUSED_MS * 2 + 2).unwrap().is_empty());
        assert!(sweep(&c, UNUSED_MS * 3).unwrap().is_empty());
        assert_eq!(sweep(&c, UNUSED_MS * 3 + 2).unwrap(), [id]);
    }

    #[test]
    fn adding_a_picture_again_clears_its_unused_time() {
        let c = conn();
        let id = add(&c, PNG, 0).unwrap();
        sweep(&c, 1_000).unwrap();
        // Unused since 1,000; the owner adds it again just before the day's sweep.
        add(&c, PNG, UNUSED_MS).unwrap();
        assert!(sweep(&c, 1_000 + UNUSED_MS).unwrap().is_empty());
        assert_eq!(count(&c), 1);
        assert!(get(&c, &id).unwrap().is_some());
    }

    #[test]
    fn a_deleted_notes_pictures_become_unused() {
        let c = conn();
        let id = add(&c, PNG, 0).unwrap();
        let note = crate::notebook::create(&c, &format!("Plan\n![a](picture:{id})\n![b](picture:ffffffffffffffff)"), 1).unwrap();
        assert_eq!(referenced(&c).unwrap(), HashSet::from([id.clone(), "ffffffffffffffff".to_string()]));
        crate::notebook::remove(&c, &note.id, 2).unwrap();
        assert!(referenced(&c).unwrap().is_empty());
        sweep(&c, 10).unwrap();
        assert_eq!(sweep(&c, 10 + UNUSED_MS).unwrap(), [id]);
    }

    #[test]
    fn the_page_is_told_the_type_of_the_bytes_not_of_the_row() {
        let c = conn();
        let id = add(&c, PNG, 0).unwrap();
        // A row whose type was altered, or whose bytes aren't a picture, isn't taken at its word.
        c.execute("UPDATE note_pictures SET mime = 'text/html' WHERE id = ?1", [&id]).unwrap();
        assert_eq!(get(&c, &id).unwrap().unwrap().mime, "text/html");
        assert_eq!(for_page(&c, &id).unwrap().unwrap().mime, "image/png");
        c.execute("UPDATE note_pictures SET bytes = ?2, mime = 'image/png' WHERE id = ?1", params![id, b"<svg onload='x'/>".to_vec()]).unwrap();
        assert!(for_page(&c, &id).unwrap().is_none());
        assert!(for_page(&c, "0123456789abcdef").unwrap().is_none());
    }

    #[test]
    fn picture_files_are_told_by_their_names() {
        assert_eq!(id_of("picture-0123456789abcdef"), Some("0123456789abcdef"));
        for name in ["picture-0123456789ABCDEF", "picture-0123", "picture-0123456789abcdef.tmp", "note-0123456789abcdef.json", "picture-"] {
            assert_eq!(id_of(name), None, "{name}");
        }
    }
}
