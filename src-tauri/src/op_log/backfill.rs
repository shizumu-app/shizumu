//! Eager backfill — runs once on the first v0.3.0 launch.
//!
//! Walks the existing v0.2.x source tables (lineages, pages,
//! shared_objects, settings) and emits one op_log entry per row, so
//! the relay (when v0.4 wires it up) sees a complete history even for
//! users who haven't typed anything since upgrading.
//!
//! Chunked + background: each `run_batch` call processes up to
//! `batch_size` rows from the current cursor table, then releases the
//! DB mutex so the UI thread can interleave queries. The cursor is
//! persisted in `op_log_meta` so a partial backfill resumes across
//! launches. Per-row skip uses `op_log.doc_id` presence so a crash
//! mid-batch is safe.

use crate::db::Db;
use rusqlite::{params, OptionalExtension};

use super::{emit_lineage, emit_page, emit_pin, emit_setting, OpLog};

const BACKFILL_FLAG: &str = "backfill_complete";
const BACKFILL_CURSOR: &str = "backfill_cursor";

const CURSOR_LINEAGES: &str = "lineages";
const CURSOR_PAGES: &str = "pages";
const CURSOR_PINS: &str = "pins";
const CURSOR_SETTINGS: &str = "settings";
const CURSOR_DONE: &str = "done";

/// Set when a device starts over in a new sequence space (reset, new relay,
/// new identity; `start_over_in_a_new_sequence_space` in commands.rs). From
/// then on a row counts as sent only once THIS run has emitted a backfill op
/// for it: ops from before — this device's own history, and above all the
/// ops other devices sent it — never reach the new relay as a create, so
/// every row needs one. Unset (0) is the first backfill after install, where
/// any op for the row is enough, exactly as before.
const BACKFILL_SINCE: &str = "backfill_since";

/// The rows a backfill has already covered, given `?2` = `backfill_since`.
const SENT_SINCE: &str = "AND (?2 = 0 OR (state != 'received' AND created_at >= ?2 \
     AND CAST(payload_blob AS TEXT) LIKE '%\"op\":\"backfill%'))";

fn backfill_since(conn: &rusqlite::Connection) -> Result<i64, String> {
    Ok(conn
        .query_row("SELECT value FROM op_log_meta WHERE key = ?", params![BACKFILL_SINCE], |r| r.get::<_, String>(0))
        .optional()
        .map_err(|e| e.to_string())?
        .and_then(|v| v.parse().ok())
        .unwrap_or(0))
}

#[derive(Debug, Clone, Copy)]
pub struct BatchState {
    pub done: bool,
    pub processed: usize,
}

/// Process up to `batch_size` rows from the current cursor table and
/// return. Drops the DB mutex on return so callers can interleave
/// other work. Idempotent: the `backfill_complete` flag short-circuits
/// subsequent calls; per-table presence checks make individual
/// batches resumable across crashes.
pub fn run_batch(db: &Db, engine: &OpLog, batch_size: usize) -> Result<BatchState, String> {
    let conn = db.lock().map_err(|e| e.to_string())?;

    let done_flag: Option<String> = conn
        .query_row(
            "SELECT value FROM op_log_meta WHERE key = ?",
            params![BACKFILL_FLAG],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if done_flag.as_deref() == Some("true") {
        return Ok(BatchState {
            done: true,
            processed: 0,
        });
    }

    let cursor: String = conn
        .query_row(
            "SELECT value FROM op_log_meta WHERE key = ?",
            params![BACKFILL_CURSOR],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or_else(|| CURSOR_LINEAGES.to_string());

    let mut next_cursor = cursor.clone();
    let processed: usize;

    match cursor.as_str() {
        CURSOR_LINEAGES => {
            processed = backfill_lineages(&conn, engine, batch_size)?;
            if processed < batch_size {
                next_cursor = CURSOR_PAGES.to_string();
            }
        }
        CURSOR_PAGES => {
            processed = backfill_pages(&conn, engine, batch_size)?;
            if processed < batch_size {
                next_cursor = CURSOR_PINS.to_string();
            }
        }
        CURSOR_PINS => {
            processed = backfill_pins(&conn, engine, batch_size)?;
            if processed < batch_size {
                next_cursor = CURSOR_SETTINGS.to_string();
            }
        }
        CURSOR_SETTINGS => {
            // Settings rows have no doc_id in op_log (setting_op uses
            // None) — we can't dedupe presence-style. Settings is
            // typically <10 rows so emit in one shot and advance.
            processed = backfill_settings(&conn, engine)?;
            next_cursor = CURSOR_DONE.to_string();
        }
        CURSOR_DONE | _ => {
            conn.execute(
                "INSERT OR REPLACE INTO op_log_meta (key, value) VALUES (?, ?)",
                params![BACKFILL_FLAG, "true"],
            )
            .map_err(|e| e.to_string())?;
            return Ok(BatchState {
                done: true,
                processed: 0,
            });
        }
    }

    // Persist the cursor every batch — even if it didn't advance —
    // so an inspection of op_log_meta after any batch shows the
    // explicit state rather than relying on the default-when-missing
    // fallback.
    conn.execute(
        "INSERT OR REPLACE INTO op_log_meta (key, value) VALUES (?, ?)",
        params![BACKFILL_CURSOR, &next_cursor],
    )
    .map_err(|e| e.to_string())?;

    let done = next_cursor == CURSOR_DONE && processed == 0;
    if done {
        conn.execute(
            "INSERT OR REPLACE INTO op_log_meta (key, value) VALUES (?, ?)",
            params![BACKFILL_FLAG, "true"],
        )
        .map_err(|e| e.to_string())?;
    }

    Ok(BatchState { done, processed })
}

/// Convenience: drive `run_batch` to completion synchronously. Tests
/// use this; the runtime uses `run_background` instead.
pub fn run(db: &Db, engine: &OpLog) -> Result<usize, String> {
    let mut total = 0usize;
    loop {
        let state = run_batch(db, engine, 1000)?;
        total += state.processed;
        if state.done {
            return Ok(total + backfill_closed_pages(db, engine)?);
        }
    }
}

/// Spawn a background thread that drives `run_batch` to completion
/// with a 10ms sleep between batches so the UI thread can interleave
/// queries on the shared DB mutex. Returns immediately. Failures are
/// logged at warn-level; the thread exits without retrying so a
/// persistent fault doesn't busy-spin.
/// Pages closed before 0.8.4 send their state once (promise #108): migration
/// 003 wrote `is_open`, and no op carried it until `set_page_open`. A page
/// whose state already travelled (`hlc_open` stamped) is left. Its own key in
/// op_log_meta, so a device whose main backfill finished long ago still runs
/// it, and a start-over (which clears op_log_meta) runs it again.
pub fn backfill_closed_pages(db: &Db, engine: &OpLog) -> Result<usize, String> {
    const KEY: &str = "closed_pages_backfilled";
    let conn = db.lock().map_err(|e| e.to_string())?;
    let done: Option<String> = conn
        .query_row("SELECT value FROM op_log_meta WHERE key = ?", params![KEY], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    if done.as_deref() == Some("true") {
        return Ok(0);
    }
    let ids: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT id FROM pages WHERE is_open = 0 AND hlc_open = 0")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        rows.filter_map(Result::ok).collect()
    };
    for id in &ids {
        emit_page(engine, &conn, id, "set_page_open", serde_json::json!({ "open": false }));
    }
    conn.execute("INSERT OR REPLACE INTO op_log_meta (key, value) VALUES (?, 'true')", params![KEY])
        .map_err(|e| e.to_string())?;
    Ok(ids.len())
}

pub fn run_background(db: Db, engine: OpLog) {
    std::thread::spawn(move || {
        const BATCH: usize = 100;
        loop {
            match run_batch(&db, &engine, BATCH) {
                Ok(state) => {
                    if state.done {
                        log::info!("op_log backfill complete");
                        if let Err(e) = backfill_closed_pages(&db, &engine) {
                            log::warn!("closed pages backfill failed (silent): {e}");
                        }
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                Err(e) => {
                    log::warn!("op_log backfill batch failed (silent): {e}");
                    return;
                }
            }
        }
    });
}

fn backfill_lineages(
    conn: &rusqlite::Connection,
    engine: &OpLog,
    batch_size: usize,
) -> Result<usize, String> {
    // Skip rows already emitted (resume after crash).
    let rows: Vec<(String, String, Option<String>, Option<String>)> = {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT id, name, mode, parent_id FROM lineages
                 WHERE id NOT IN (SELECT doc_id FROM op_log WHERE doc_id IS NOT NULL {SENT_SINCE})
                 LIMIT ?1",
            ))
            .map_err(|e| e.to_string())?;
        let rs = stmt
            .query_map(params![batch_size as i64, backfill_since(conn)?], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        rs
    };

    let n = rows.len();
    for (id, name, mode, parent_id) in rows {
        emit_lineage(
            engine,
            conn,
            &id,
            "backfill_create_lineage",
            serde_json::json!({
                "name": name,
                "mode": mode,
                "parent_id": parent_id,
            }),
        );
    }
    Ok(n)
}

fn backfill_pages(
    conn: &rusqlite::Connection,
    engine: &OpLog,
    batch_size: usize,
) -> Result<usize, String> {
    let rows: Vec<(
        String,
        String,
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    )> = {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT id, date, page_number, content_json, what_matters_now, lineage_id, what_shifted
                 FROM pages
                 WHERE id NOT IN (SELECT doc_id FROM op_log WHERE doc_id IS NOT NULL {SENT_SINCE})
                 LIMIT ?1",
            ))
            .map_err(|e| e.to_string())?;
        let rs = stmt
            .query_map(params![batch_size as i64, backfill_since(conn)?], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        rs
    };

    let n = rows.len();
    for (id, date, page_number, content_json, what_matters_now, lineage_id, what_shifted) in rows {
        emit_page(
            engine,
            conn,
            &id,
            "backfill_page_initial_state",
            serde_json::json!({
                "date": date,
                "page_number": page_number,
                "content_json": content_json,
                "what_matters_now": what_matters_now,
                "lineage_id": lineage_id,
                "what_shifted": what_shifted,
            }),
        );
    }
    Ok(n)
}

fn backfill_pins(
    conn: &rusqlite::Connection,
    engine: &OpLog,
    batch_size: usize,
) -> Result<usize, String> {
    let rows: Vec<(
        String,
        Option<String>,
        Option<String>,
        String,
        Option<String>,
        String,
        String,
        bool,
        i64,
    )> = {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT id, lineage_id, source_page_id, object_type, title, content, status, auto_insert, position
                 FROM shared_objects
                 WHERE id NOT IN (SELECT doc_id FROM op_log WHERE doc_id IS NOT NULL {SENT_SINCE})
                 LIMIT ?1",
            ))
            .map_err(|e| e.to_string())?;
        let rs = stmt
            .query_map(params![batch_size as i64, backfill_since(conn)?], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        rs
    };

    let n = rows.len();
    for (id, lineage_id, source_page_id, object_type, title, content, status, auto_insert, position) in rows {
        emit_pin(
            engine,
            conn,
            &id,
            "backfill_create_pin",
            serde_json::json!({
                "lineage_id": lineage_id,
                "source_page_id": source_page_id,
                "object_type": object_type,
                "title": title,
                "content": content,
                "status": status,
                "auto_insert": auto_insert,
                "position": position,
            }),
        );
    }
    Ok(n)
}

fn backfill_settings(conn: &rusqlite::Connection, engine: &OpLog) -> Result<usize, String> {
    let rows: Vec<(String, String)> = {
        let mut stmt = conn
            .prepare("SELECT key, value FROM settings")
            .map_err(|e| e.to_string())?;
        let rs = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        rs
    };

    // sync_revoked and friends never leave this device — see
    // LOCAL_ONLY_SETTINGS's doc comment. emit_setting already no-ops for
    // these, but skipping them here too keeps the returned count honest
    // (a backfill that "processed" a row that produced no op is
    // misleading) and keeps the intent visible at the call site that
    // actually walks the settings table.
    let rows: Vec<(String, String)> = rows
        .into_iter()
        .filter(|(key, _)| !super::LOCAL_ONLY_SETTINGS.contains(&key.as_str()))
        .collect();
    let n = rows.len();
    for (key, value) in rows {
        emit_setting(engine, conn, &key, Some(&value));
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::op_log::OpLogEngine;
    use crate::test_helpers::{insert_lineage, insert_page, insert_pin, test_db};
    use std::sync::Arc;

    fn make_engine(db: &Db) -> OpLog {
        Arc::new(OpLogEngine::load(&db.lock().unwrap()).unwrap())
    }

    fn count_op_log(db: &Db) -> i64 {
        db.lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM op_log", [], |r| r.get(0))
            .unwrap()
    }

    fn count_meta(db: &Db, key: &str) -> Option<String> {
        db.lock()
            .unwrap()
            .query_row(
                "SELECT value FROM op_log_meta WHERE key = ?",
                params![key],
                |r| r.get(0),
            )
            .ok()
    }

    #[test]
    fn empty_db_backfill_marks_complete_with_zero_ops() {
        let db = test_db();
        let engine = make_engine(&db);

        let emitted = run(&db, &engine).unwrap();
        assert_eq!(emitted, 0);
        assert_eq!(count_op_log(&db), 0);
        assert_eq!(count_meta(&db, BACKFILL_FLAG).as_deref(), Some("true"));
    }

    #[test]
    fn seeded_db_backfill_emits_one_op_per_row_and_only_once() {
        let db = test_db();
        let engine = make_engine(&db);

        {
            let conn = db.lock().unwrap();
            let lin = insert_lineage(&conn, "morning pages", "discrete");
            let p1 = insert_page(&conn, "2026-05-01", 1);
            let _p2 = insert_page(&conn, "2026-05-02", 1);
            insert_pin(&conn, &lin, &p1, "note", "hello");
            conn.execute(
                "INSERT INTO settings (key, value) VALUES ('lock_timeout_minutes', '30')",
                [],
            )
            .unwrap();
        }

        let emitted = run(&db, &engine).unwrap();
        // 1 lineage + 2 pages + 1 pin + 1 setting = 5
        assert_eq!(emitted, 5);
        assert_eq!(count_op_log(&db), 5);

        let conn = db.lock().unwrap();
        let by_kind: std::collections::HashMap<String, i64> = {
            let mut stmt = conn
                .prepare("SELECT op_kind, COUNT(*) FROM op_log GROUP BY op_kind")
                .unwrap();
            stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
                .unwrap()
                .filter_map(|r| r.ok())
                .collect()
        };
        assert_eq!(by_kind.get("lineage_op"), Some(&1));
        assert_eq!(by_kind.get("page_blob"), Some(&2));
        assert_eq!(by_kind.get("pin_op"), Some(&1));
        assert_eq!(by_kind.get("setting_op"), Some(&1));
        drop(conn);

        let emitted_again = run(&db, &engine).unwrap();
        assert_eq!(emitted_again, 0);
        assert_eq!(count_op_log(&db), 5);
    }

    /// A backfill is the whole of what a device that starts over sends, so a
    /// row's every synced field has to ride on it. The pin's carried no
    /// status, no carry-forward and no place in the list, and a fresh laptop
    /// joining a reset phone got three carry-forward pins back as plain ones
    /// (2026-10-23); the page's carried no `what_shifted`, which the merge
    /// arm reads.
    #[test]
    fn a_backfill_carries_every_synced_field_of_its_row() {
        let db = test_db();
        let engine = make_engine(&db);
        let (page, pin) = {
            let conn = db.lock().unwrap();
            let lin = insert_lineage(&conn, "the book", "discrete");
            let page = insert_page(&conn, "2026-05-01", 1);
            conn.execute("UPDATE pages SET what_shifted = 'the quay floods twice' WHERE id = ?", [&page]).unwrap();
            let pin = insert_pin(&conn, &lin, &page, "note", "every chapter ends on a question");
            conn.execute(
                "UPDATE shared_objects SET status = 'orphaned', auto_insert = 1, position = 3 WHERE id = ?",
                [&pin],
            ).unwrap();
            (page, pin)
        };
        run(&db, &engine).unwrap();
        let conn = db.lock().unwrap();
        let fields = |id: &str| -> serde_json::Value {
            let blob: Vec<u8> = conn
                .query_row("SELECT payload_blob FROM op_log WHERE doc_id = ?", [id], |r| r.get(0))
                .unwrap();
            serde_json::from_slice::<serde_json::Value>(&blob).unwrap()["fields"].clone()
        };
        let p = fields(&pin);
        assert_eq!(p["status"], "orphaned");
        assert_eq!(p["auto_insert"], true);
        assert_eq!(p["position"], 3);
        assert_eq!(fields(&page)["what_shifted"], "the quay floods twice");
    }

    /// `sync_revoked` is device-local (`LOCAL_ONLY_SETTINGS`). A device
    /// that upgrades into the op-log system with that flag already set
    /// (revoked, then user re-enrolled and the flag lingers, or any other
    /// path that leaves it in `settings`) must not backfill it into
    /// op_log — that would broadcast the revocation to every peer on next
    /// sync.
    #[test]
    fn backfill_settings_skips_local_only_keys() {
        let db = test_db();
        let engine = make_engine(&db);

        {
            let conn = db.lock().unwrap();
            conn.execute(
                "INSERT INTO settings (key, value) VALUES ('sync_revoked', '1')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO settings (key, value) VALUES ('lock_timeout_minutes', '30')",
                [],
            )
            .unwrap();
        }

        let emitted = run(&db, &engine).unwrap();
        // Only the normal setting counts — sync_revoked is skipped, not
        // just emitted-and-later-filtered.
        assert_eq!(emitted, 1);

        let conn = db.lock().unwrap();
        let n: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM op_log WHERE json_extract(CAST(payload_blob AS TEXT), '$.key') = 'sync_revoked'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 0, "sync_revoked must never appear in op_log");
    }

    /// Chunked semantics: with a small batch size, run_batch processes
    /// only that many rows per call, persists the cursor, and resumes
    /// on the next call. The DB lock is released between batches.
    #[test]
    fn run_batch_chunks_and_persists_cursor() {
        let db = test_db();
        let engine = make_engine(&db);

        {
            let conn = db.lock().unwrap();
            for i in 0..5 {
                let _ = insert_lineage(&conn, &format!("lin-{i}"), "discrete");
            }
            for i in 0..7 {
                let _ = insert_page(&conn, "2026-05-15", i + 1);
            }
        }

        // First batch: 3 lineages
        let s1 = run_batch(&db, &engine, 3).unwrap();
        assert_eq!(s1.processed, 3);
        assert_eq!(s1.done, false);
        assert_eq!(count_meta(&db, BACKFILL_CURSOR).as_deref(), Some("lineages"));

        // Second batch: 2 remaining lineages, advances cursor to pages
        let s2 = run_batch(&db, &engine, 3).unwrap();
        assert_eq!(s2.processed, 2);
        assert_eq!(s2.done, false);
        assert_eq!(count_meta(&db, BACKFILL_CURSOR).as_deref(), Some("pages"));

        // Third batch: 3 pages
        let s3 = run_batch(&db, &engine, 3).unwrap();
        assert_eq!(s3.processed, 3);
        assert_eq!(s3.done, false);

        // Drive remaining batches to completion.
        let mut total = s1.processed + s2.processed + s3.processed;
        loop {
            let s = run_batch(&db, &engine, 3).unwrap();
            total += s.processed;
            if s.done {
                break;
            }
        }
        assert_eq!(total, 12, "5 lineages + 7 pages");
        assert_eq!(count_meta(&db, BACKFILL_FLAG).as_deref(), Some("true"));
    }

    /// Resume after crash: simulate a partial backfill by manually
    /// setting the cursor to pages with only 3/5 lineages emitted.
    /// The presence check (`doc_id NOT IN op_log`) must skip the 3
    /// already-emitted ones on resume — no duplicates.
    #[test]
    fn run_batch_resumes_without_duplicates_after_partial() {
        let db = test_db();
        let engine = make_engine(&db);

        let mut lineage_ids: Vec<String> = Vec::new();
        {
            let conn = db.lock().unwrap();
            for i in 0..5 {
                lineage_ids.push(insert_lineage(&conn, &format!("lin-{i}"), "discrete"));
            }
        }

        // Crash mid-lineages — emit 3 ops manually, leave cursor on lineages.
        let s = run_batch(&db, &engine, 3).unwrap();
        assert_eq!(s.processed, 3);
        assert_eq!(count_op_log(&db), 3);

        // Resume: next batch processes the remaining 2, advances to pages.
        let s2 = run_batch(&db, &engine, 10).unwrap();
        assert_eq!(s2.processed, 2);
        // Each lineage emitted exactly once — no duplicates.
        let conn = db.lock().unwrap();
        for id in &lineage_ids {
            let n: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM op_log WHERE doc_id = ?",
                    params![id],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(n, 1, "each lineage backfilled exactly once");
        }
    }

    /// Pages closed before 0.8.4 (migration 003 wrote is_open, no op ever
    /// carried it) send their state once, so the other device closes them
    /// too (promise #108). A page whose state already travelled is left.
    #[test]
    fn closed_pages_send_their_state_once() {
        let db = test_db();
        let engine = make_engine(&db);
        let (closed, open, stamped) = {
            let conn = db.lock().unwrap();
            let closed = insert_page(&conn, "2026-11-04", 1);
            let open = insert_page(&conn, "2026-11-05", 1);
            let stamped = insert_page(&conn, "2026-11-06", 1);
            conn.execute("UPDATE pages SET is_open = 0 WHERE id IN (?, ?)", params![&closed, &stamped]).unwrap();
            conn.execute("UPDATE pages SET hlc_open = 5 WHERE id = ?", params![&stamped]).unwrap();
            (closed, open, stamped)
        };
        run(&db, &engine).unwrap();
        let closes = |id: &str| -> i64 {
            db.lock().unwrap().query_row(
                "SELECT COUNT(*) FROM op_log WHERE json_extract(CAST(payload_blob AS TEXT), '$.op') = 'set_page_open'
                   AND json_extract(CAST(payload_blob AS TEXT), '$.page_id') = ?
                   AND json_extract(CAST(payload_blob AS TEXT), '$.fields.open') = 0", params![id], |r| r.get(0)).unwrap()
        };
        assert_eq!(closes(&closed), 1, "a closed page sends its state");
        assert_eq!(closes(&open), 0, "an open page sends nothing");
        assert_eq!(closes(&stamped), 0, "a page whose state already travelled is left");
        run(&db, &engine).unwrap();
        assert_eq!(closes(&closed), 1, "and only once");
    }
}
