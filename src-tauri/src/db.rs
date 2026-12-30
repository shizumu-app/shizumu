use rusqlite::Connection;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

pub type Db = Arc<Mutex<Connection>>;

/// Run `write` as one write to disk, or none of it: everything it did is
/// undone when it fails, or when the app stops before the end. A savepoint,
/// so it also fits inside a transaction the caller has open, or another of
/// these. `err` turns a database error into the caller's own.
pub fn at_once<T, E>(
    conn: &Connection,
    err: impl Fn(rusqlite::Error) -> E,
    write: impl FnOnce() -> Result<T, E>,
) -> Result<T, E> {
    conn.execute_batch("SAVEPOINT at_once").map_err(&err)?;
    let done = write().and_then(|v| conn.execute_batch("RELEASE at_once").map(|()| v).map_err(&err));
    if done.is_err() {
        // A full disk can make SQLite undo the whole transaction by itself.
        // Then there is no savepoint left, and nothing left to undo.
        let _ = conn.execute_batch("ROLLBACK TO at_once; RELEASE at_once");
    }
    done
}

pub fn init_db(app_data_dir: PathBuf, passphrase: Option<&str>) -> Result<Db, String> {
    std::fs::create_dir_all(&app_data_dir).ok();

    // historically named settles.db — kept for backward compatibility
    let db_path = app_data_dir.join("settles.db");

    let conn = if db_path.exists() {
        // Try to open existing database
        match passphrase {
            Some(key) => {
                // Try encrypted first
                match crate::crypto::open_encrypted(&db_path, key) {
                    Ok(c) => c,
                    Err(_) => {
                        // Fall back to unencrypted (legacy db or failed migration)
                        log::info!("encrypted open failed, falling back to unencrypted");
                        let c = crate::crypto::open_unencrypted(&db_path).map_err(|e| {
                            // Neither opened it. An encrypted file means the key
                            // we found was not its key (stale, or another
                            // profile's): ask for the passphrase.
                            if looks_plaintext(&db_path) {
                                format!("failed to open database: {e}")
                            } else {
                                format!("{NEEDS_PASSPHRASE}: {e}")
                            }
                        })?;
                        // Clean stale keyring entry since db is actually unencrypted
                        let _ = crate::crypto::delete_key();
                        c
                    }
                }
            }
            None => {
                // No passphrase — try unencrypted, if that fails it might be encrypted
                match crate::crypto::open_unencrypted(&db_path) {
                    Ok(c) => c,
                    Err(e) if looks_plaintext(&db_path) => {
                        // A plain file that will not open is damaged, not
                        // locked: there is no passphrase to ask for.
                        return Err(format!("failed to open database: {e}"));
                    }
                    Err(e) => {
                        return Err(format!("{NEEDS_PASSPHRASE}: {e}"));
                    }
                }
            }
        }
    } else {
        // New database — create it as plain SQLite (no cipher pragmas)
        rusqlite::Connection::open(&db_path)
            .map_err(|e| format!("failed to create database: {e}"))?
    };

    // Enable WAL mode for better concurrent read performance
    conn.execute_batch("PRAGMA journal_mode=WAL;")
        .map_err(|e| format!("failed to set WAL mode: {e}"))?;

    // Run migrations
    run_migrations(&conn)?;

    Ok(Arc::new(Mutex::new(conn)))
}

/// What `init_db` says when the file is encrypted and no passphrase was
/// found for it. Matched by `needs_passphrase`, so keep the two together.
const NEEDS_PASSPHRASE: &str = "database appears to be encrypted — passphrase required";

/// A plain SQLite file starts with this header, and keeps it when the pages
/// behind it are damaged; an encrypted one starts with random salt. The one
/// way to tell "damaged" from "locked" without the key.
fn looks_plaintext(path: &std::path::Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; 16];
    std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut head)).is_ok()
        && &head == b"SQLite format 3\0"
}

/// Did the launch fail only for want of the passphrase? Then the lock
/// screen can ask for it; anything else is a file the app could not open.
pub fn needs_passphrase(err: &str) -> bool {
    err.starts_with(NEEDS_PASSPHRASE)
}

/// What the app runs on when the real file could not be opened: an empty,
/// migrated database in memory, so every subsystem starts, and nothing is
/// ever written to the file the writer's pages are in. The screen blocks
/// writing until the real one is open (commands.rs, `startup_failure`).
pub fn init_placeholder() -> Result<Db, String> {
    let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
    run_migrations(&conn)?;
    Ok(Arc::new(Mutex::new(conn)))
}

/// Every schema migration, in order, as one list.
///
/// This used to be written out twice — once here and once in
/// `test_helpers::apply_migrations` — so a new migration that reached
/// production could be missing from every test's schema, and the tests
/// would fail with `no such column` long after the code was correct.
/// One list, two callers.
pub(crate) const MIGRATIONS: &[&str] = &[
        include_str!("../migrations/001_initial.sql"),
        include_str!("../migrations/002_settings.sql"),
        include_str!("../migrations/003_focus_model.sql"),
        include_str!("../migrations/004_session_markers.sql"),
        include_str!("../migrations/005_blocks.sql"),
        include_str!("../migrations/006_lineage.sql"),
        include_str!("../migrations/007_content_json.sql"),
        include_str!("../migrations/008_shared_objects.sql"),
        include_str!("../migrations/009_shukonin_sessions.sql"),
        include_str!("../migrations/010_trail_modes.sql"),
        include_str!("../migrations/011_global_pins.sql"),
        include_str!("../migrations/012_pin_auto_insert.sql"),
        include_str!("../migrations/013_pin_pointer_semantics.sql"),
        include_str!("../migrations/014_page_refs.sql"),
        include_str!("../migrations/015_pin_refs.sql"),
        include_str!("../migrations/016_op_log.sql"),
        include_str!("../migrations/017_sync_state.sql"),
        include_str!("../migrations/018_applied_hlc_ts.sql"),
        include_str!("../migrations/019_pages_yjs_state.sql"),
        include_str!("../migrations/020_pin_diverged.sql"),
        include_str!("../migrations/021_op_log_merge_error.sql"),
        include_str!("../migrations/022_sync_error_history.sql"),
        include_str!("../migrations/023_attachments.sql"),
        include_str!("../migrations/024_epochs.sql"),
        include_str!("../migrations/025_attachment_object_key.sql"),
        include_str!("../migrations/026_attachment_object_epoch.sql"),
        include_str!("../migrations/027_attachment_gc_swept.sql"),
        include_str!("../migrations/028_attachment_upload_backoff.sql"),
        include_str!("../migrations/029_page_field_hlc.sql"),
        include_str!("../migrations/030_page_open_hlc.sql"),
        include_str!("../migrations/031_relay_deletes_owed.sql"),
        include_str!("../migrations/032_attachment_refused_for_room.sql"),
];

pub fn run_migrations(conn: &Connection) -> Result<(), String> {
    let migrations = MIGRATIONS;

    for migration_sql in migrations {
        // execute_batch handles multi-statement scripts including
        // multi-line CREATE TABLE and SQL line comments natively.
        // ALTER TABLE may fail if column already exists — that's OK.
        let result = conn.execute_batch(migration_sql);
        if let Err(e) = result {
            let msg = e.to_string();
            if msg.contains("duplicate column") || msg.contains("already exists") {
                continue;
            }
            return Err(format!("migration error: {msg}"));
        }
    }

    // Migration 013: make shared_objects.source_page_id nullable.
    // SQLite does not support ALTER COLUMN, so we recreate the table only if
    // the column is still NOT NULL (i.e. this migration has not yet run).
    let needs_013 = conn
        .prepare("PRAGMA table_info(shared_objects)")
        .and_then(|mut stmt| {
            stmt.query_map([], |row| {
                let name: String = row.get(1)?;
                let notnull: i32 = row.get(3)?;
                Ok((name, notnull))
            })
            .and_then(|rows| {
                Ok(rows
                    .filter_map(|r| r.ok())
                    .any(|(name, notnull)| name == "source_page_id" && notnull == 1))
            })
        })
        .unwrap_or(false);

    if needs_013 {
        // Preserve applied_hlc_ts (migration 018) through the recreate
        // on a fresh DB. On an already-recreated DB, needs_013 is false
        // and this branch is skipped.
        conn.execute_batch(
            "PRAGMA foreign_keys = OFF;
             BEGIN;
             CREATE TABLE shared_objects_new (
                 id TEXT PRIMARY KEY,
                 lineage_id TEXT REFERENCES lineages(id),
                 source_page_id TEXT REFERENCES pages(id),
                 object_type TEXT NOT NULL,
                 title TEXT,
                 content TEXT NOT NULL,
                 status TEXT NOT NULL DEFAULT 'open',
                 position INTEGER NOT NULL DEFAULT 0,
                 auto_insert INTEGER NOT NULL DEFAULT 0,
                 created_at TEXT NOT NULL,
                 updated_at TEXT NOT NULL,
                 applied_hlc_ts INTEGER NOT NULL DEFAULT 0,
                 -- diverged (migration 020) MUST be here. This recreate runs
                 -- AFTER the migration loop, so on a fresh DB it fires right
                 -- after 020 added the column and, without this line, dropped
                 -- it again — leaving the whole first session querying a
                 -- column that does not exist. getPins and create_pin's
                 -- SELECT both name it, so pinning silently did nothing until
                 -- the SECOND launch re-added it. Any column a later ALTER
                 -- adds has to be mirrored here too.
                 diverged INTEGER NOT NULL DEFAULT 0
             );
             INSERT INTO shared_objects_new
                 SELECT id, lineage_id, source_page_id, object_type, title, content,
                        status, position, auto_insert, created_at, updated_at,
                        applied_hlc_ts, diverged
                 FROM shared_objects;
             DROP TABLE shared_objects;
             ALTER TABLE shared_objects_new RENAME TO shared_objects;
             CREATE INDEX IF NOT EXISTS idx_shared_objects_lineage ON shared_objects(lineage_id);
             CREATE INDEX IF NOT EXISTS idx_shared_objects_page ON shared_objects(source_page_id);
             COMMIT;
             PRAGMA foreign_keys = ON;",
        )
        .map_err(|e| format!("migration 013 error: {e}"))?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::test_helpers::{insert_lineage, insert_page, insert_pin, test_db};
    use rusqlite::Connection;

    // ─── a launch that cannot open the file says why ────────────────────

    fn temp_data_dir() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("shizumu-init-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_damaged_plain_database_is_not_mistaken_for_a_locked_one() {
        // The header survives, the pages behind it do not. Asking for a
        // passphrase this file never had would send the writer looking for one.
        let dir = temp_data_dir();
        let mut bytes = b"SQLite format 3\0".to_vec();
        bytes.extend(std::iter::repeat(0xA5u8).take(8192));
        std::fs::write(dir.join("settles.db"), bytes).unwrap();
        let err = super::init_db(dir.clone(), None).err().expect("a damaged file does not open");
        assert!(!super::needs_passphrase(&err), "said: {err}");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn an_encrypted_database_without_its_passphrase_asks_for_it() {
        let dir = temp_data_dir();
        let path = dir.join("settles.db");
        crate::crypto::open_encrypted(&path, "the right one").unwrap()
            .execute_batch("CREATE TABLE t (v TEXT);").unwrap();
        let none = super::init_db(dir.clone(), None).err().expect("no key, no open");
        assert!(super::needs_passphrase(&none), "said: {none}");
        let wrong = super::init_db(dir.clone(), Some("a stale one")).err().expect("wrong key, no open");
        assert!(super::needs_passphrase(&wrong), "said: {wrong}");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn the_placeholder_has_the_schema_and_no_file() {
        let db = super::init_placeholder().unwrap();
        let conn = db.lock().unwrap();
        let path: String = conn.query_row("PRAGMA database_list", [], |r| r.get(2)).unwrap();
        assert_eq!(path, "", "nothing the writer types can land in a file from here");
        conn.query_row("SELECT count(*) FROM pages", [], |r| r.get::<_, i64>(0)).unwrap();
    }

    // The migration loop adds `diverged` (020), then the needs_013 block
    // recreates shared_objects. That recreate ran AFTER 020 and, by omitting
    // the column, dropped it — but only in the REAL run_migrations path. The
    // test harness (test_helpers::apply_migrations) skips the recreate, so
    // every existing test saw a `diverged` that production dropped on first
    // launch. This exercises run_migrations directly so the two cannot
    // diverge silently again.
    #[test]
    fn the_shared_objects_recreate_keeps_the_diverged_column() {
        let conn = Connection::open_in_memory().unwrap();
        super::run_migrations(&conn).unwrap();
        let has_diverged = conn
            .prepare("PRAGMA table_info(shared_objects)")
            .unwrap()
            .query_map([], |r| r.get::<_, String>(1))
            .unwrap()
            .filter_map(|r| r.ok())
            .any(|name| name == "diverged");
        assert!(
            has_diverged,
            "the shared_objects recreate dropped the diverged column"
        );
        // And it is queryable, which is what actually broke.
        conn.execute_batch("SELECT diverged FROM shared_objects LIMIT 0")
            .expect("diverged must be selectable after migrations");
    }

    #[test]
    fn all_migrations_apply_cleanly() {
        let db = test_db();
        let conn = db.lock().unwrap();

        let tables: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();

        for expected in &[
            "lineages",
            "lines",
            "pages",
            "shared_objects",
            "op_log",
            "op_log_meta",
            "hlc_state",
        ] {
            assert!(
                tables.iter().any(|t| t == expected),
                "missing table after migrations: {expected}"
            );
        }
    }

    /// Verifies that migration 016 (op_log foundation) applies cleanly on
    /// top of the v0.2.x schema (migrations 001-015) without disturbing
    /// existing pages / lineages / pins / lines data.
    ///
    /// Mirrors the upgrade path a real v0.2.16 user takes when they install
    /// v0.3.0 for the first time.
    #[test]
    fn op_log_migration_round_trip() {
        let conn = Connection::open_in_memory().expect("in-memory conn");

        // Apply migrations 001-015 only — this is the v0.2.x state right
        // before phase 13 lands.
        let pre_op_log = [
            include_str!("../migrations/001_initial.sql"),
            include_str!("../migrations/002_settings.sql"),
            include_str!("../migrations/003_focus_model.sql"),
            include_str!("../migrations/004_session_markers.sql"),
            include_str!("../migrations/005_blocks.sql"),
            include_str!("../migrations/006_lineage.sql"),
            include_str!("../migrations/007_content_json.sql"),
            include_str!("../migrations/008_shared_objects.sql"),
            include_str!("../migrations/009_shukonin_sessions.sql"),
            include_str!("../migrations/010_trail_modes.sql"),
            include_str!("../migrations/011_global_pins.sql"),
            include_str!("../migrations/012_pin_auto_insert.sql"),
            include_str!("../migrations/013_pin_pointer_semantics.sql"),
            include_str!("../migrations/014_page_refs.sql"),
            include_str!("../migrations/015_pin_refs.sql"),
        ];
        for sql in pre_op_log {
            for statement in sql.split(';') {
                let trimmed = statement.trim();
                if !trimmed.is_empty() {
                    let result = conn.execute_batch(trimmed);
                    if let Err(e) = result {
                        let msg = e.to_string();
                        if msg.contains("duplicate column") || msg.contains("already exists") {
                            continue;
                        }
                        panic!("pre-op_log migration failed: {msg}");
                    }
                }
            }
        }

        // Seed with realistic-looking v0.2.x data.
        let lineage_id = insert_lineage(&conn, "project alpha", "continuous");
        let page_a = insert_page(&conn, "2026-05-01", 1);
        let page_b = insert_page(&conn, "2026-05-02", 1);
        let _pin_id = insert_pin(&conn, &lineage_id, &page_a, "note", "json only — no xml");
        conn.execute(
            "UPDATE pages SET lineage_id = ? WHERE id IN (?, ?)",
            rusqlite::params![&lineage_id, &page_a, &page_b],
        )
        .expect("attach pages to lineage");

        // Snapshot row counts so we can verify nothing is disturbed.
        let pages_before: i64 = conn
            .query_row("SELECT COUNT(*) FROM pages", [], |r| r.get(0))
            .unwrap();
        let lineages_before: i64 = conn
            .query_row("SELECT COUNT(*) FROM lineages", [], |r| r.get(0))
            .unwrap();
        let pins_before: i64 = conn
            .query_row("SELECT COUNT(*) FROM shared_objects", [], |r| r.get(0))
            .unwrap();

        // Apply migration 016 — the op_log foundation.
        let op_log_sql = include_str!("../migrations/016_op_log.sql");
        for statement in op_log_sql.split(';') {
            let trimmed = statement.trim();
            if !trimmed.is_empty() {
                conn.execute_batch(trimmed)
                    .unwrap_or_else(|e| panic!("016_op_log.sql failed on: {trimmed}\n{e}"));
            }
        }

        // New tables exist.
        for table in &["op_log", "op_log_meta", "hlc_state"] {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name = ?",
                    rusqlite::params![table],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(exists, 1, "table {table} should exist after migration 016");
        }

        // Existing data untouched.
        let pages_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM pages", [], |r| r.get(0))
            .unwrap();
        let lineages_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM lineages", [], |r| r.get(0))
            .unwrap();
        let pins_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM shared_objects", [], |r| r.get(0))
            .unwrap();
        assert_eq!(pages_before, pages_after, "pages row count drifted");
        assert_eq!(lineages_before, lineages_after, "lineages row count drifted");
        assert_eq!(pins_before, pins_after, "shared_objects row count drifted");

        // op_log starts empty — eager backfill is 13.7's job, not the
        // migration's. The migration only adds the table.
        let op_log_rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM op_log", [], |r| r.get(0))
            .unwrap();
        assert_eq!(op_log_rows, 0, "op_log should start empty after migration");

        // Migration 016 must be idempotent (running it twice is a no-op,
        // not an error — important for repeated app launches).
        for statement in op_log_sql.split(';') {
            let trimmed = statement.trim();
            if !trimmed.is_empty() {
                conn.execute_batch(trimmed)
                    .expect("016 should be idempotent on re-apply");
            }
        }
    }
}
