//! rig_page — the loom rig's way to write a page on an earlier day.
//!
//! Story S3 (edit earlier pages) needs a page dated before today on the
//! writer's laptop, and the owner ruled it is written by the rig as a row
//! with a fixed past date, never by moving a clock. Nothing in the app
//! makes such a page, so this does it through the app's own functions:
//! `create_new_page_inner` (which already takes a date), the focus and the
//! content saves, and `create_pin_inner` for a pinned line, each emitting
//! the same op the app would. The page then syncs to the other device like
//! any page written there.
//!
//! Built only with `--features rig` (never in a release build) and run by
//! the rig against the test profile's database, which is unencrypted.
//!
//! usage:
//!   rig_page --db <settles.db> --date YYYY-MM-DD --focus <text>
//!            [--line <text>]... [--pin <text of a line>]... [--closed]
//!            [--clear-like <start of a focus>]
//!
//! `--clear-like` first deletes every page on that date whose focus starts
//! with the given words, and every blank page there (no focus, no content), as a user's delete does (delete_page_rows and its
//! tombstone, so the other device drops it too). A story's earlier page is
//! written each run on the same fixed date; without this the day holds one
//! page per run, and opening the day by its date opens the oldest
//! (A16 2026-11-14, S3: every check read last night's page).
//!
//! Prints `{"id": "<page id>", "date": "...", "page_number": n}`.
//!
//! `--closed` closes the page through `set_page_open`, as the app does since
//! 0.8.4: the row and its op, so the other device closes it too (#108).

use rusqlite::{params, Connection};
use serde_json::json;
use shizumu_lib::{commands, op_log};
use std::sync::{Arc, Mutex};

fn main() {
    if let Err(e) = run() {
        eprintln!("rig_page: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let mut db_path = None;
    let mut date = None;
    let mut focus = String::new();
    let mut lines: Vec<String> = Vec::new();
    let mut pins: Vec<String> = Vec::new();
    let mut closed = false;
    let mut clear_like: Option<String> = None;
    let mut delete: Vec<String> = Vec::new();
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut val = || args.next().ok_or_else(|| format!("{a} needs a value"));
        match a.as_str() {
            "--db" => db_path = Some(val()?),
            "--date" => date = Some(val()?),
            "--focus" => focus = val()?,
            "--line" => lines.push(val()?),
            "--pin" => pins.push(val()?),
            "--closed" => closed = true,
            "--clear-like" => clear_like = Some(val()?),
            // Pages a scene made, deleted as the app deletes one (its synced
            // op), and nothing written: a scenario's undo (S125, 2026-11-23).
            "--delete" => delete.push(val()?),
            other => return Err(format!("unknown argument {other}")),
        }
    }
    let db_path = db_path.ok_or("--db is required")?;
    if !delete.is_empty() {
        let conn = Connection::open(&db_path).map_err(|e| format!("open {db_path}: {e}"))?;
        conn.busy_timeout(std::time::Duration::from_secs(10)).map_err(|e| e.to_string())?;
        let engine: op_log::OpLog = Arc::new(op_log::OpLogEngine::load(&conn).map_err(|e| e.to_string())?);
        let mut deleted = 0usize;
        for id in &delete {
            if commands::delete_page_rows(&conn, id)? > 0 {
                engine.try_apply(&conn, commands::delete_page_op(id));
                deleted += 1;
            }
        }
        println!("{}", json!({ "deleted": deleted }));
        return Ok(());
    }
    let date = date.ok_or("--date is required")?;
    if chrono::NaiveDate::parse_from_str(&date, "%Y-%m-%d").is_err() {
        return Err(format!("--date {date} is not YYYY-MM-DD"));
    }
    for p in &pins {
        if !lines.contains(p) {
            return Err(format!("--pin {p:?} is not one of the --line values"));
        }
    }

    let conn = Connection::open(&db_path).map_err(|e| format!("open {db_path}: {e}"))?;
    // The app may be running on the same file: wait for its lock rather
    // than fail on it.
    conn.busy_timeout(std::time::Duration::from_secs(10)).map_err(|e| e.to_string())?;
    let engine: op_log::OpLog = Arc::new(op_log::OpLogEngine::load(&conn).map_err(|e| e.to_string())?);
    let mut cleared = 0usize;
    if let Some(prefix) = clear_like.as_deref() {
        if prefix.trim().is_empty() {
            return Err("--clear-like needs the start of a focus, not nothing".into());
        }
        let ids: Vec<String> = {
            let mut stmt = conn
                // And the blank pages there: no focus, no content. Two came
                // back on 2 nov during the proves of 2026-11-14 (a page made
                // or brought back blank when the one open was deleted, not
                // yet explained; docs/loom-0.8.3-dogfood.md), and the date
                // opened the first of them.
                .prepare("SELECT id FROM pages WHERE date = ?1 AND (substr(what_matters_now, 1, length(?2)) = ?2 \
                          OR (COALESCE(what_matters_now, '') = '' AND COALESCE(content_json, '') = ''))")
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map(params![&date, prefix], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };
        for id in &ids {
            if commands::delete_page_rows(&conn, id)? > 0 {
                engine.try_apply(&conn, commands::delete_page_op(id));
                cleared += 1;
            }
        }
    }
    let db = Arc::new(Mutex::new(conn));

    let page = commands::create_new_page_inner(&db, &engine, &date)?.page;
    if !focus.is_empty() {
        commands::update_what_matters_now_inner(&db, &engine, &page.id, &focus)?;
    }

    let mut blocks = Vec::new();
    for line in &lines {
        let mut attrs = serde_json::Map::new();
        if pins.contains(line) {
            let pin = commands::create_pin_inner(&db, &engine, None, page.id.clone(), "note".into(), line.clone(), None)?;
            attrs.insert("pinId".into(), json!(pin.id));
        }
        blocks.push(json!({ "type": "paragraph", "attrs": attrs, "content": [{ "type": "text", "text": line }] }));
    }
    let content = json!({ "type": "doc", "content": blocks }).to_string();
    // As save_page_content does: the page op, then the pin caches the save
    // rewrote (a pinned line's cache becomes its block, pinId stamped).
    let pin_changes = commands::save_page_content_inner(&db, &page.id, &content, None)?;
    {
        let conn = db.lock().map_err(|e| e.to_string())?;
        op_log::emit_page(&engine, &conn, &page.id, "save_page_content", json!({ "content_json": &content }));
        commands::emit_pin_cache_changes(&engine, &conn, &pin_changes);
    }
    // Closed as the app closes a page since 0.8.4: the row and its op, so the
    // other device follows (promise #108).
    if closed {
        commands::set_page_open_inner(&db, &engine, &page.id, false)?;
    }
    println!("{}", json!({ "id": page.id, "date": page.date, "page_number": page.page_number, "cleared": cleared }));
    Ok(())
}
