//! Calendar import: a private calendar address (the "secret address in iCal format" Google,
//! Outlook and iCloud offer) read every half hour, two weeks either side of now, so time away
//! during a meeting labels itself, scheduled focus waits out meetings, and the palette knows the
//! next one. The calendar is only read; nothing goes back to it.

use std::path::PathBuf;
use std::thread;
use std::time::Duration;

use rrule::RRuleSet;
use rusqlite::{params, Connection};
use serde::Serialize;

use crate::db;

const URLS_KEY: &str = "calendar_urls";
const STATUS_KEY: &str = "calendar_status";
const READ_EVERY: Duration = Duration::from_secs(30 * 60);
const FIRST_AFTER: Duration = Duration::from_secs(45);
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// How far back and ahead each read looks.
const WINDOW_MS: i64 = 14 * DAY_MS;
/// How long a meeting that has passed is kept, so Chrono's older days still show them.
const KEEP_MS: i64 = 400 * DAY_MS;
/// Occurrences of one recurring event within the window, at most; a daily one has 29.
const MAX_OCCURRENCES: u16 = 200;
const TIMEOUT: Duration = Duration::from_secs(30);

type Result<T> = std::result::Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Event {
    pub start_ms: i64,
    pub end_ms: i64,
    pub title: String,
    /// The video call to join it by (Zoom, Google Meet, Teams…), when the event names one.
    pub link: Option<String>,
}

impl Event {
    /// Its call link, only while it passes `call_service`: one kept under an older, looser check
    /// is never joined or said to be joinable.
    pub fn joinable(&self) -> Option<&str> {
        self.link.as_deref().filter(|l| call_service(l).is_some())
    }
}

// ---------- the call to join ----------

/// Video call services by the host their links are on, and what to call them.
const CALL_HOSTS: [(&str, &str); 11] = [
    ("zoom.us", "Zoom"),
    ("zoomgov.com", "Zoom"),
    ("meet.google.com", "Google Meet"),
    ("teams.microsoft.com", "Microsoft Teams"),
    ("teams.live.com", "Microsoft Teams"),
    ("webex.com", "Webex"),
    ("whereby.com", "Whereby"),
    ("meet.jit.si", "Jitsi Meet"),
    ("chime.aws", "Amazon Chime"),
    ("gotomeeting.com", "GoTo Meeting"),
    ("around.co", "Around"),
];

/// The host of an http(s) address, lower case: the part before the first / ? # or \ (a browser
/// takes \ for /), less a port of digits only. None for anything else there, such as a user name
/// ("zoom.us@evil.example" opens evil.example) or an escaped character.
fn host(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    let authority = rest.split(['/', '?', '#', '\\']).next()?;
    let host = match authority.split_once(':') {
        Some((host, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => host,
        Some(_) => return None,
        None => authority,
    };
    let plain = !host.is_empty() && host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
    plain.then(|| host.to_ascii_lowercase())
}

/// The call link `link` when it passes `call_service`.
fn joinable(link: Option<String>) -> Option<String> {
    link.filter(|l| call_service(l).is_some())
}

/// The service a call link is on ("Zoom"), when it's one Kairo knows.
pub fn call_service(url: &str) -> Option<&'static str> {
    let host = host(url)?;
    CALL_HOSTS.iter().find(|(h, _)| host == *h || host.ends_with(&format!(".{h}"))).map(|(_, name)| *name)
}

/// The first video call link in some text: an http(s) address on a known call service, cut at the
/// first space or bracket and without trailing punctuation.
pub fn call_link(text: &str) -> Option<String> {
    let mut rest = text;
    while let Some(at) = rest.find("http") {
        let tail = &rest[at..];
        let end = tail.find(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\'' | '(' | ')' | '[' | ']' | '{' | '}' | '|')).unwrap_or(tail.len());
        let url = tail[..end].trim_end_matches(['.', ',', ';', ':', '!', '?']);
        if call_service(url).is_some() {
            return Some(url.to_string());
        }
        rest = &tail[4..];
    }
    None
}

// ---------- reading a calendar ----------

/// An iCalendar file's lines, with long lines that continue on the next (indented) one joined.
fn unfold(ics: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for line in ics.lines() {
        match (line.strip_prefix(' ').or_else(|| line.strip_prefix('\t')), lines.last_mut()) {
            (Some(rest), Some(last)) => last.push_str(rest),
            _ => lines.push(line.to_string()),
        }
    }
    lines
}

/// One property: its name, its parameters as written (";TZID=..."), and its value.
struct Prop {
    name: String,
    params: String,
    value: String,
}

impl Prop {
    fn parse(line: &str) -> Option<Self> {
        let (head, value) = line.split_once(':')?;
        let (name, params) = head.split_once(';').map_or((head, ""), |(n, p)| (n, p));
        Some(Prop { name: name.to_ascii_uppercase(), params: params.to_string(), value: value.to_string() })
    }

    /// The property as a line `rrule` reads, under another name: a DTEND or RECURRENCE-ID read as
    /// a DTSTART or EXDATE.
    fn as_line(&self, name: &str) -> String {
        if self.params.is_empty() {
            format!("{name}:{}", self.value)
        } else {
            format!("{name};{}:{}", self.params, self.value)
        }
    }

    /// A date with no time of day: an all-day event's.
    fn is_date(&self) -> bool {
        self.params.to_ascii_uppercase().contains("VALUE=DATE") && !self.params.to_ascii_uppercase().contains("VALUE=DATE-TIME")
            || self.value.trim().len() == 8
    }
}

/// When a DTSTART-like property falls, in unix milliseconds, time zone and all. `rrule` reads
/// dates only alongside a rule or extra dates, so the same date is given as one.
fn instant(prop: &Prop) -> Option<i64> {
    let set: RRuleSet = format!("{}\n{}", prop.as_line("DTSTART"), prop.as_line("RDATE")).parse().ok()?;
    Some(set.get_dt_start().timestamp_millis())
}

/// An iCalendar DURATION like "PT1H30M" or "P1D", in milliseconds.
fn duration_ms(value: &str) -> Option<i64> {
    let (negative, value) = value.strip_prefix('-').map_or((false, value), |v| (true, v));
    let mut rest = value.trim_start_matches('+').strip_prefix('P')?;
    let mut total = 0i64;
    let mut in_time = false;
    while !rest.is_empty() {
        if let Some(r) = rest.strip_prefix('T') {
            in_time = true;
            rest = r;
            continue;
        }
        let digits = rest.find(|c: char| !c.is_ascii_digit())?;
        let n: i64 = rest[..digits].parse().ok()?;
        let unit = rest[digits..].chars().next()?;
        total += n * match (unit, in_time) {
            ('W', false) => 7 * DAY_MS,
            ('D', false) => DAY_MS,
            ('H', true) => 3_600_000,
            ('M', true) => 60_000,
            ('S', true) => 1_000,
            _ => return None,
        };
        rest = &rest[digits + 1..];
    }
    Some(if negative { -total } else { total })
}

/// Text as iCalendar escapes it: "\," for a comma, "\n" for a line break.
fn unescape(text: &str) -> String {
    text.replace("\\n", " ").replace("\\N", " ").replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\").trim().to_string()
}

/// The timed events in a calendar file that overlap [from, to), recurring ones expanded. All-day,
/// cancelled and free ("transparent") events don't count as meetings; a recurring event's moved
/// or cancelled occurrence follows its own entry.
pub fn parse(ics: &str, from_ms: i64, to_ms: i64) -> Vec<Event> {
    let mut events: Vec<Vec<Prop>> = Vec::new();
    let mut current: Option<Vec<Prop>> = None;
    for line in unfold(ics) {
        match line.trim_end() {
            "BEGIN:VEVENT" => current = Some(Vec::new()),
            "END:VEVENT" => events.extend(current.take()),
            line => {
                if let (Some(props), Some(prop)) = (current.as_mut(), Prop::parse(line)) {
                    props.push(prop);
                }
            }
        }
    }
    let find =|props: &Vec<Prop>, name: &str| -> Option<usize> { props.iter().position(|p| p.name == name) };

    // Occurrences moved or cancelled on their own, by the event they belong to.
    let mut moved: std::collections::HashMap<String, Vec<String>> = std::collections::HashMap::new();
    for props in &events {
        if let (Some(uid), Some(rid)) = (find(props, "UID"), find(props, "RECURRENCE-ID")) {
            moved.entry(props[uid].value.clone()).or_default().push(props[rid].as_line("EXDATE"));
        }
    }

    let mut out = Vec::new();
    for props in &events {
        let value = |name: &str| find(props, name).map(|i| props[i].value.trim().to_ascii_uppercase());
        if value("STATUS").as_deref() == Some("CANCELLED") || value("TRANSP").as_deref() == Some("TRANSPARENT") {
            continue;
        }
        let Some(start) = find(props, "DTSTART").map(|i| &props[i]) else { continue };
        if start.is_date() {
            continue;
        }
        let Some(first_ms) = instant(start) else { continue };
        let length = match (find(props, "DTEND"), find(props, "DURATION")) {
            (Some(end), _) => instant(&props[end]).map(|end| end - first_ms),
            (None, Some(d)) => duration_ms(&props[d].value),
            (None, None) => None,
        };
        let Some(length) = length.filter(|&l| l > 0) else { continue };
        let title = find(props, "SUMMARY").map(|i| unescape(&props[i].value)).filter(|t| !t.is_empty()).unwrap_or_else(|| "Meeting".into());
        // Where calendars put the call: Google's own field, the standard CONFERENCE and URL, then
        // the location and the description, where invitations paste it.
        let link = ["X-GOOGLE-CONFERENCE", "CONFERENCE", "URL", "LOCATION", "DESCRIPTION", "X-ALT-DESC"]
            .iter()
            .flat_map(|name| props.iter().filter(move |p| p.name == *name))
            .find_map(|p| call_link(&unescape(&p.value)));

        let repeats = props.iter().any(|p| matches!(p.name.as_str(), "RRULE" | "RDATE"));
        let recurring: Vec<String> = props.iter().filter(|p| matches!(p.name.as_str(), "RRULE" | "RDATE" | "EXDATE")).map(|p| p.as_line(&p.name)).collect();
        let starts = if !repeats || find(props, "RECURRENCE-ID").is_some() {
            vec![first_ms]
        } else {
            let mut text = vec![start.as_line("DTSTART")];
            text.extend(recurring);
            if let Some(uid) = find(props, "UID") {
                text.extend(moved.get(&props[uid].value).into_iter().flatten().cloned());
            }
            let Ok(set) = text.join("\n").parse::<RRuleSet>() else { continue };
            let tz = set.get_dt_start().timezone();
            let at = |ms: i64| chrono::DateTime::from_timestamp_millis(ms).map(|t| t.with_timezone(&tz));
            let (Some(after), Some(before)) = (at(from_ms - length), at(to_ms)) else { continue };
            set.after(after).before(before).all(MAX_OCCURRENCES).dates.iter().map(|d| d.timestamp_millis()).collect()
        };
        for s in starts {
            if s < to_ms && s + length > from_ms {
                out.push(Event { start_ms: s, end_ms: s + length, title: title.clone(), link: link.clone() });
            }
        }
    }
    out.sort_by_key(|e| e.start_ms);
    out
}

// ---------- keeping them ----------

/// Replaces every event kept with `events`; a read uses `replace_window`, which keeps the past.
#[cfg(test)]
pub fn store(conn: &Connection, events: &[Event]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM calendar_events", [])?;
    for e in events {
        tx.execute("INSERT INTO calendar_events (start_ms, end_ms, title, link) VALUES (?1, ?2, ?3, ?4)", params![e.start_ms, e.end_ms, e.title, e.link])?;
    }
    tx.commit()
}

/// Replaces the events starting in [from, to) with `events`, leaving older ones as the last read
/// left them: a meeting cancelled or moved inside the window goes or moves, and the past stays.
pub fn replace_window(conn: &Connection, events: &[Event], from: i64, to: i64) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM calendar_events WHERE start_ms >= ?1 AND start_ms < ?2", params![from, to])?;
    for e in events.iter().filter(|e| e.start_ms >= from && e.start_ms < to) {
        tx.execute("INSERT INTO calendar_events (start_ms, end_ms, title, link) VALUES (?1, ?2, ?3, ?4)", params![e.start_ms, e.end_ms, e.title, e.link])?;
    }
    tx.commit()
}

/// Drops meetings that ended more than 400 days ago; returns how many.
pub fn prune_old(conn: &Connection, now: i64) -> rusqlite::Result<usize> {
    conn.execute("DELETE FROM calendar_events WHERE end_ms < ?1", [now - KEEP_MS])
}

/// Drops every meeting that has ended ("Forget past meetings"); returns how many.
pub fn forget_past(conn: &Connection, now: i64) -> rusqlite::Result<usize> {
    conn.execute("DELETE FROM calendar_events WHERE end_ms <= ?1", [now])
}

/// How long the calendar had meetings within [from, to): clipped to it, with overlapping meetings
/// counted once.
pub fn meeting_ms(conn: &Connection, from: i64, to: i64) -> rusqlite::Result<i64> {
    Ok(merged(conn, from, to)?.iter().map(|(start, end)| end - start).sum())
}

/// The stretches of [from, to) with a meeting, earliest first: clipped to it, with overlapping
/// meetings made one.
pub fn merged(conn: &Connection, from: i64, to: i64) -> rusqlite::Result<Vec<(i64, i64)>> {
    let mut out = Vec::new();
    let mut covered_to = from;
    for e in between(conn, from, to)? {
        let (start, end) = (e.start_ms.max(from).max(covered_to), e.end_ms.min(to));
        if end > start {
            out.push((start, end));
            covered_to = end;
        }
    }
    Ok(out)
}

/// Events overlapping [from, to), earliest first.
pub fn between(conn: &Connection, from: i64, to: i64) -> rusqlite::Result<Vec<Event>> {
    let mut stmt = conn.prepare("SELECT start_ms, end_ms, title, link FROM calendar_events WHERE end_ms > ?1 AND start_ms < ?2 ORDER BY start_ms")?;
    let events = stmt.query_map(params![from, to], |r| Ok(Event { start_ms: r.get(0)?, end_ms: r.get(1)?, title: r.get(2)?, link: r.get(3)? }))?.collect();
    events
}

/// The call of the meeting called `title` that starts at `start_ms`, when one by that name has a
/// call that passes `call_service` (one kept under an older check may not).
pub fn link_of(conn: &Connection, start_ms: i64, title: &str) -> rusqlite::Result<Option<String>> {
    let mut stmt = conn.prepare("SELECT link FROM calendar_events WHERE start_ms = ?1 AND title = ?2 AND link IS NOT NULL")?;
    let links = stmt.query_map(params![start_ms, title], |r| r.get::<_, Option<String>>(0))?;
    for link in links {
        if let Some(link) = joinable(link?) {
            return Ok(Some(link));
        }
    }
    Ok(None)
}

/// The meeting going on at `at`, if any.
pub fn busy_at(conn: &Connection, at: i64) -> rusqlite::Result<Option<Event>> {
    Ok(between(conn, at, at + 1)?.into_iter().next())
}

/// The next meeting starting after `at`, within the days kept.
pub fn next_after(conn: &Connection, at: i64) -> rusqlite::Result<Option<Event>> {
    Ok(between(conn, at, at + WINDOW_MS)?.into_iter().find(|e| e.start_ms > at))
}

// ---------- the addresses ----------

/// The calendar addresses to read, one per line.
pub fn urls(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    Ok(db::get_setting(conn, URLS_KEY)?.unwrap_or_default().lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect())
}

/// Keeps the addresses given, one per line; each must be a web address (webcal:// counts).
pub fn set_urls(conn: &Connection, text: &str) -> Result<Vec<String>> {
    let urls: Vec<String> = text.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect();
    if let Some(bad) = urls.iter().find(|u| !["https://", "http://", "webcal://"].iter().any(|s| u.to_ascii_lowercase().starts_with(s))) {
        return Err(format!("{bad} isn't a calendar address; it should start with https:// or webcal://."));
    }
    db::set_setting(conn, URLS_KEY, &urls.join("\n")).map_err(err)?;
    if urls.is_empty() {
        // What is ahead goes with the address; what happened stays until it's forgotten.
        conn.execute("DELETE FROM calendar_events WHERE end_ms > ?1", [chrono::Utc::now().timestamp_millis()]).map_err(err)?;
        db::set_setting(conn, STATUS_KEY, "").map_err(err)?;
    }
    Ok(urls)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub urls: Vec<String>,
    /// When the calendars were last read, and what came of it.
    pub read_ms: Option<i64>,
    pub events: usize,
    pub error: Option<String>,
}

pub fn status(conn: &Connection) -> rusqlite::Result<Status> {
    let saved = db::get_setting(conn, STATUS_KEY)?.unwrap_or_default();
    let mut parts = saved.splitn(3, '|');
    let read_ms = parts.next().and_then(|p| p.parse().ok());
    let events = parts.next().and_then(|p| p.parse().ok()).unwrap_or(0);
    let error = parts.next().map(String::from).filter(|e| !e.is_empty());
    Ok(Status { urls: urls(conn)?, read_ms, events, error })
}

/// Reads every calendar and keeps their events, if any calendar could be read; the status says
/// how many, or what went wrong.
pub fn read_now(conn: &Connection, now_ms: i64) -> rusqlite::Result<Status> {
    let urls = urls(conn)?;
    if urls.is_empty() {
        return status(conn);
    }
    let mut events = Vec::new();
    let mut errors = Vec::new();
    let mut any = false;
    for url in &urls {
        match fetch(url) {
            Ok(ics) => {
                any = true;
                events.extend(parse(&ics, now_ms - WINDOW_MS, now_ms + WINDOW_MS));
            }
            Err(e) => errors.push(e),
        }
    }
    if any {
        events.sort_by_key(|e| e.start_ms);
        replace_window(conn, &events, now_ms - WINDOW_MS, now_ms + WINDOW_MS)?;
        prune_old(conn, now_ms)?;
    }
    db::set_setting(conn, STATUS_KEY, &format!("{now_ms}|{}|{}", events.len(), errors.join("; ")))?;
    status(conn)
}

/// A calendar file from the web.
fn fetch(url: &str) -> Result<String> {
    // A webcal address is the same file over https.
    let url = match url.get(..9) {
        Some(scheme) if scheme.eq_ignore_ascii_case("webcal://") => format!("https://{}", &url[9..]),
        _ => url.to_string(),
    };
    // rustls needs its cryptography chosen once per process; the updater does the same.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let host = url.split("://").nth(1).and_then(|r| r.split('/').next()).unwrap_or("the calendar").to_string();
    tauri::async_runtime::block_on(async {
        let client = reqwest::Client::builder().timeout(TIMEOUT).build().map_err(err)?;
        let response = client.get(&url).send().await.map_err(|_| format!("Couldn't reach {host}."))?;
        if !response.status().is_success() {
            return Err(format!("{host} said {}; is the address still right?", response.status()));
        }
        let text = response.text().await.map_err(err)?;
        if !text.contains("BEGIN:VCALENDAR") {
            return Err(format!("{host} didn't send a calendar."));
        }
        Ok(text)
    })
}

/// Every half hour: reads the calendars, then labels time away during meetings that have ended.
pub fn spawn(db_path: PathBuf) {
    thread::Builder::new()
        .name("kairo-calendar".into())
        .spawn(move || {
            thread::sleep(FIRST_AFTER);
            let conn = match db::open(&db_path) {
                Ok(conn) => conn,
                Err(e) => return eprintln!("calendar: cannot open the database: {e}"),
            };
            loop {
                let now = chrono::Utc::now().timestamp_millis();
                if !urls(&conn).unwrap_or_default().is_empty() {
                    if let Err(e) = read_now(&conn, now) {
                        eprintln!("calendar: {e}");
                    }
                }
                if let Err(e) = crate::away::label_meetings(&conn, now) {
                    eprintln!("calendar: {e}");
                }
                thread::sleep(READ_EVERY);
            }
        })
        .expect("failed to start calendar thread");
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{TimeZone, Utc};

    fn ms(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> i64 {
        Utc.with_ymd_and_hms(y, mo, d, h, mi, 0).unwrap().timestamp_millis()
    }

    #[test]
    fn a_call_link_is_found_where_calendars_put_it() {
        let ics = "BEGIN:VCALENDAR\r
BEGIN:VEVENT\r
UID:a\r
SUMMARY:Standup\r
DTSTART:20261026T090000Z\r
DTEND:20261026T091500Z\r
DESCRIPTION:Notes: https://docs.example.com/agenda\\nJoin Zoom Meeting\\nhttps://us02web.zoom.us/j/8\r
 1234567?pwd=abc. Meeting ID: 812 3456\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:b\r
SUMMARY:1:1\r
DTSTART:20261026T100000Z\r
DTEND:20261026T103000Z\r
LOCATION:Room 4 or https://meet.google.com/abc-defg-hij\r
X-GOOGLE-CONFERENCE:https://meet.google.com/xyz-wxyz-xyz\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:c\r
SUMMARY:Review\r
DTSTART:20261026T110000Z\r
DTEND:20261026T120000Z\r
LOCATION:Microsoft Teams Meeting <https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0>\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:d\r
SUMMARY:Lunch\r
DTSTART:20261026T120000Z\r
DTEND:20261026T130000Z\r
LOCATION:https://maps.example.com/cafe\r
END:VEVENT\r
END:VCALENDAR\r
";
        let events = parse(ics, ms(2026, 10, 26, 0, 0), ms(2026, 10, 27, 0, 0));
        let links: Vec<(&str, Option<&str>)> = events.iter().map(|e| (e.title.as_str(), e.link.as_deref())).collect();
        assert_eq!(
            links,
            vec![
                // Past the docs link, folded across lines, the trailing full stop left off.
                ("Standup", Some("https://us02web.zoom.us/j/81234567?pwd=abc")),
                // Google's own field wins over one pasted in the location.
                ("1:1", Some("https://meet.google.com/xyz-wxyz-xyz")),
                ("Review", Some("https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0")),
                // A link that isn't a call.
                ("Lunch", None),
            ]
        );
        assert_eq!(call_service("https://us02web.zoom.us/j/1"), Some("Zoom"));
        assert_eq!(call_service("https://evilzoom.us/j/1"), None);
        assert_eq!(call_service("https://zoom.us.example.com/j/1"), None);
    }

    #[test]
    fn a_call_link_is_on_the_host_it_names_and_no_other() {
        // Read as zoom.us by a cut at ':' or '@', but a browser opens evil.example.
        assert_eq!(call_service("https://zoom.us:x@evil.example/"), None);
        assert_eq!(call_service("https://zoom.us@evil.example/"), None);
        // A browser takes '\' for '/', so the host is evil.example.
        assert_eq!(call_service("https://evil.example\\.zoom.us/"), None);
        assert_eq!(call_service("https://evil.example%2f.zoom.us/"), None);
        assert_eq!(call_service("https://zoom.us:/j/1"), None);
        assert_eq!(call_service("https://zoom.us:44x/j/1"), None);
        assert_eq!(call_service("https://:443/j/1"), None);
        assert_eq!(call_service("https://us02web.zoom.us:443/j/1"), Some("Zoom"));
        assert_eq!(call_service("https://MEET.Google.com/abc"), Some("Google Meet"));
        assert_eq!(call_service("https://zoom.us?x=1"), Some("Zoom"));
    }

    #[test]
    fn a_link_is_kept_with_its_meeting_and_forgotten_with_its_title() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        let e = Event { start_ms: 1_000, end_ms: 2_000, title: "Standup".into(), link: Some("https://meet.google.com/abc".into()) };
        store(&conn, &[e.clone()]).unwrap();
        assert_eq!(between(&conn, 0, 3_000).unwrap(), vec![e]);
    }

    const ICS: &str = "BEGIN:VCALENDAR\r
VERSION:2.0\r
BEGIN:VEVENT\r
UID:standup\r
SUMMARY:Daily stand\\, up\r
DTSTART:20261026T090000Z\r
DTEND:20261026T091500Z\r
RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR\r
EXDATE:20261028T090000Z\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:standup\r
RECURRENCE-ID:20261029T090000Z\r
SUMMARY:Daily stand\\, up (moved)\r
DTSTART:20261029T100000Z\r
DTEND:20261029T101500Z\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:review\r
SUMMARY:Design review with a long title that the calendar folds onto\r
  the next line\r
DTSTART;TZID=Europe/London:20261027T140000\r
DURATION:PT1H\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:holiday\r
SUMMARY:Holiday\r
DTSTART;VALUE=DATE:20261030\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:cancelled\r
SUMMARY:Cancelled thing\r
STATUS:CANCELLED\r
DTSTART:20261027T120000Z\r
DTEND:20261027T130000Z\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:lunch\r
SUMMARY:Lunch (free)\r
TRANSP:TRANSPARENT\r
DTSTART:20261027T120000Z\r
DTEND:20261027T130000Z\r
END:VEVENT\r
END:VCALENDAR\r
";

    #[test]
    fn calendars_give_their_meetings_with_repeats_moves_and_time_zones() {
        let events = parse(ICS, ms(2026, 10, 26, 0, 0), ms(2026, 10, 31, 0, 0));
        let seen: Vec<(i64, &str)> = events.iter().map(|e| (e.start_ms, e.title.as_str())).collect();
        assert_eq!(
            seen,
            [
                (ms(2026, 10, 26, 9, 0), "Daily stand, up"),
                (ms(2026, 10, 27, 9, 0), "Daily stand, up"),
                // London is on GMT again after 25 October, so 14:00 there is 14:00 UTC.
                (ms(2026, 10, 27, 14, 0), "Design review with a long title that the calendar folds onto the next line"),
                // Wednesday's stand-up is excepted, Thursday's moved to 10:00.
                (ms(2026, 10, 29, 10, 0), "Daily stand, up (moved)"),
                (ms(2026, 10, 30, 9, 0), "Daily stand, up"),
            ]
        );
        assert_eq!(events[0].end_ms - events[0].start_ms, 15 * 60_000);
        assert_eq!(events[2].end_ms - events[2].start_ms, 60 * 60_000);
    }

    #[test]
    fn meetings_are_kept_and_found_by_time() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        store(&conn, &parse(ICS, ms(2026, 10, 26, 0, 0), ms(2026, 10, 31, 0, 0))).unwrap();
        assert_eq!(busy_at(&conn, ms(2026, 10, 27, 14, 30)).unwrap().map(|e| e.title.starts_with("Design review")), Some(true));
        assert!(busy_at(&conn, ms(2026, 10, 27, 15, 30)).unwrap().is_none());
        assert_eq!(next_after(&conn, ms(2026, 10, 27, 9, 30)).unwrap().map(|e| e.start_ms), Some(ms(2026, 10, 27, 14, 0)));
    }

    #[test]
    fn addresses_are_checked_and_durations_read() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        assert!(set_urls(&conn, "ftp://example.com/cal.ics").is_err());
        assert_eq!(set_urls(&conn, "\n webcal://example.com/basic.ics \n").unwrap(), ["webcal://example.com/basic.ics"]);
        assert_eq!(duration_ms("PT1H30M"), Some(90 * 60_000));
        assert_eq!(duration_ms("P1DT2H"), Some(26 * 3_600_000));
        assert_eq!(duration_ms("nonsense"), None);
    }

    const H: i64 = 3_600_000;

    fn ev(start_ms: i64, end_ms: i64, title: &str) -> Event {
        Event { start_ms, end_ms, title: title.into(), link: None }
    }

    #[test]
    fn a_meeting_to_join_is_found_by_its_start_and_title() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        let link = "https://meet.google.com/abc".to_string();
        let with_link = Event { link: Some(link.clone()), ..ev(H, 2 * H, "A") };
        store(&conn, &[with_link.clone(), ev(H, 2 * H, "B")]).unwrap();
        assert_eq!(link_of(&conn, H, "A").unwrap(), Some(link.clone()));
        assert_eq!(link_of(&conn, H, "B").unwrap(), None);
        assert_eq!(link_of(&conn, H + 1, "A").unwrap(), None);
        assert_eq!(link_of(&conn, H, "C").unwrap(), None);
        // The same meeting twice (from two calendars), only the second with the call.
        store(&conn, &[ev(H, 2 * H, "A"), with_link]).unwrap();
        assert_eq!(link_of(&conn, H, "A").unwrap(), Some(link));
    }

    #[test]
    fn a_link_kept_under_the_old_check_is_not_joined() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        let bad = Event { link: Some("https://zoom.us@evil.example/".into()), ..ev(H, 2 * H, "A") };
        let good = Event { link: Some("https://meet.google.com/abc".into()), ..ev(H, 2 * H, "A") };
        store(&conn, &[bad.clone()]).unwrap();
        assert_eq!(link_of(&conn, H, "A").unwrap(), None);
        assert_eq!(bad.joinable(), None);
        // Kept twice, the bad one first: the one that passes is joined.
        store(&conn, &[bad, good.clone()]).unwrap();
        assert_eq!(link_of(&conn, H, "A").unwrap().as_deref(), Some("https://meet.google.com/abc"));
        assert_eq!(good.joinable(), Some("https://meet.google.com/abc"));
    }

    #[test]
    fn a_read_replaces_only_the_window_it_read() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        let now = 100 * DAY_MS;
        // Three weeks ago (older than the window), yesterday, and one that will be cancelled.
        store(&conn, &[ev(now - 21 * DAY_MS, now - 21 * DAY_MS + H, "old"), ev(now - DAY_MS, now - DAY_MS + H, "yesterday"), ev(now + DAY_MS, now + DAY_MS + H, "cancelled")]).unwrap();
        replace_window(&conn, &[ev(now - DAY_MS, now - DAY_MS + H, "yesterday"), ev(now + 2 * DAY_MS, now + 2 * DAY_MS + H, "new")], now - WINDOW_MS, now + WINDOW_MS).unwrap();
        let titles: Vec<String> = between(&conn, 0, i64::MAX).unwrap().into_iter().map(|e| e.title).collect();
        assert_eq!(titles, ["old", "yesterday", "new"]);
    }

    #[test]
    fn meeting_time_merges_overlaps_and_clips_to_the_range() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        let day = 50 * DAY_MS;
        store(&conn, &[
            ev(day + 10 * H, day + 11 * H, "a"),
            ev(day + 10 * H + 30 * 60_000, day + 12 * H, "overlaps a"),
            ev(day - H, day + H, "from the night before"),
            ev(day + 23 * H, day + 25 * H, "runs past midnight"),
        ]).unwrap();
        // 00:00-01:00, 10:00-12:00 and 23:00-24:00.
        assert_eq!(meeting_ms(&conn, day, day + DAY_MS).unwrap(), 4 * H);
        assert_eq!(meeting_ms(&conn, day + DAY_MS, day + 2 * DAY_MS).unwrap(), H);
        assert_eq!(meeting_ms(&conn, day + 13 * H, day + 14 * H).unwrap(), 0);
    }

    #[test]
    fn the_past_is_pruned_after_400_days_and_forgotten_on_request() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        let now = 1000 * DAY_MS;
        store(&conn, &[ev(now - 401 * DAY_MS, now - 401 * DAY_MS + H, "ancient"), ev(now - 5 * DAY_MS, now - 5 * DAY_MS + H, "last week"), ev(now + DAY_MS, now + DAY_MS + H, "tomorrow")]).unwrap();
        assert_eq!(prune_old(&conn, now).unwrap(), 1);
        assert_eq!(between(&conn, 0, i64::MAX).unwrap().len(), 2);
        assert_eq!(forget_past(&conn, now).unwrap(), 1);
        assert_eq!(between(&conn, 0, i64::MAX).unwrap().iter().map(|e| e.title.as_str()).collect::<Vec<_>>(), ["tomorrow"]);
    }

    #[test]
    fn removing_the_addresses_clears_what_is_ahead_but_keeps_the_past() {
        let conn = db::open(std::path::Path::new(":memory:")).unwrap();
        let now = chrono::Utc::now().timestamp_millis();
        store(&conn, &[ev(now - 2 * DAY_MS, now - 2 * DAY_MS + H, "past"), ev(now + 2 * DAY_MS, now + 2 * DAY_MS + H, "ahead")]).unwrap();
        set_urls(&conn, "https://example.com/a.ics").unwrap();
        set_urls(&conn, "").unwrap();
        assert_eq!(between(&conn, 0, i64::MAX).unwrap().iter().map(|e| e.title.as_str()).collect::<Vec<_>>(), ["past"]);
    }
}
