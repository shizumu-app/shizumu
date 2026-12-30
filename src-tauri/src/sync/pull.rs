//! Pull-pass orchestrator: walks the relay's per-user log forward
//! from `last_seen_user_seq`, fetches each blob, decrypts it, and
//! parks the result in op_log with state='received'.
//!
//! Phase 14.7 scope is a SKELETON. `apply_remote_op` is wired up but
//! only writes received rows to op_log — it does NOT fold the
//! decrypted payload back into pages / lineages / pins / settings
//! tables. The real merge surface (CRDT-aware, idempotent by user_seq
//! and by content) is its own slice; this commit gives the wire path
//! the place to live and proves end-to-end transit.
//!
//! Re-entrant: a crash mid-pass leaves `last_seen_user_seq` un-bumped
//! for any op that didn't make it all the way to a 'received' row, so
//! the next pass picks up from the right place.

use crate::db::Db;
use crate::sync::config::{self, SyncConfig};
use crate::sync::keys::{DeviceKeys, UserKeys};
use crate::sync::wire::pull::{get_blob, get_ops, RemoteOp};
use crate::sync::wire::WireError;
use rusqlite::{params, Connection, OptionalExtension};

/// How many ops per GET /ops batch. Spec §5.4 caps `limit` at 500; we
/// pick a smaller value so a single failure has less to re-pull.
pub const PULL_BATCH_LIMIT: i64 = 100;

/// How many blob fetches a single batch may have in flight at once. Only
/// the waiting overlaps — ordering and cursor semantics are decided
/// afterwards, sequentially, exactly as before.
pub const PULL_FETCH_CONCURRENCY: usize = 6;

#[derive(Debug, Default, Clone)]
pub struct PullStats {
    pub batches: usize,
    pub ops_fetched: usize,
    pub ops_received: usize,
    pub ops_skipped_duplicate: usize,
    pub ops_skipped_decrypt_error: usize,
    /// This pass applied a snapshot (bootstrap). It moved rows into the
    /// local tables like ops do, and may have removed the placeholder page
    /// a screen has open, so the worker announces it as received work
    /// even when no op came after the snapshot.
    pub bootstrapped: bool,
}

#[derive(Debug)]
pub enum PullError {
    Db(String),
    Wire(WireError),
}

impl std::fmt::Display for PullError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PullError::Db(s) => write!(f, "db: {s}"),
            PullError::Wire(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for PullError {}

impl From<rusqlite::Error> for PullError {
    fn from(e: rusqlite::Error) -> Self {
        PullError::Db(e.to_string())
    }
}

impl From<WireError> for PullError {
    fn from(e: WireError) -> Self {
        PullError::Wire(e)
    }
}

/// Run one pull pass. Returns when the relay reports `has_more=false`
/// or a wire error stops progress.
pub fn run_pass(
    db: &Db,
    cfg: &SyncConfig,
    user_keys: &UserKeys,
    device_keys: &DeviceKeys,
) -> Result<PullStats, PullError> {
    if !cfg.is_active() {
        return Ok(PullStats::default());
    }
    let relay = cfg
        .relay_url
        .as_deref()
        .expect("is_active() guarantees relay_url");
    let user_id = cfg
        .user_id
        .as_deref()
        .expect("is_active() guarantees user_id");

    let mut stats = PullStats::default();
    let mut cursor = match crate::sync::snapshot::bootstrap(db, cfg, user_keys, device_keys)? {
        Some(seq) => {
            stats.bootstrapped = true;
            seq
        }
        None => cfg.last_seen_user_seq,
    };

    loop {
        // GET /ops is HTTP — no lock held.
        let resp = get_ops(relay, device_keys, user_id, cursor, Some(PULL_BATCH_LIMIT), None)?;
        if resp.ops.is_empty() {
            break;
        }
        stats.batches += 1;
        stats.ops_fetched += resp.ops.len();

        // Process in user_seq order so the cursor advances
        // monotonically even if a mid-batch fetch fails.
        // Secondary sort: lineage_op before page_blob before pin_op
        // so create ops land before the content ops that depend on them.
        let mut sorted = resp.ops;
        sorted.sort_by(|a, b| {
            a.user_seq.cmp(&b.user_seq).then_with(|| {
                fn kind_order(k: &str) -> u8 {
                    match k {
                        "setting_op" => 0,
                        "lineage_op" => 1,
                        "page_blob" => 2,
                        "pin_op" => 3,
                        "page_yjs" => 4,
                        "tombstone" => 5,
                        _ => 6,
                    }
                }
                kind_order(&a.op_kind).cmp(&kind_order(&b.op_kind))
            })
        });

        // Fetch this batch's blobs in parallel, ingest in order. Ordering
        // and cursor semantics are untouched: only the waiting overlaps.
        // Duplicates are excluded up front so a re-pull does not re-download.
        // This is an OPTIMIZATION, not the source of truth: ingest_one's
        // lock-scoped already_have check below is still what decides
        // DuplicateSkipped. Do not fold the two into one check — that would
        // mean holding the db lock across the fetch threads below.
        let already: std::collections::HashSet<i64> = {
            let conn = db.lock().map_err(|e| PullError::Db(e.to_string()))?;
            let mut stmt = conn.prepare("SELECT user_seq FROM op_log WHERE user_seq IS NOT NULL")
                .map_err(|e| PullError::Db(e.to_string()))?;
            let rows = stmt.query_map([], |r| r.get::<_, i64>(0)).map_err(|e| PullError::Db(e.to_string()))?;
            rows.filter_map(Result::ok).collect()
        };
        let to_fetch: Vec<&RemoteOp> = sorted.iter()
            .filter(|op| !already.contains(&op.user_seq) && op.op_kind != crate::op_log::OpKind::SNAPSHOT)
            .collect();
        let mut prefetched: std::collections::HashMap<i64, Result<Vec<u8>, WireError>> =
            std::collections::HashMap::with_capacity(to_fetch.len());
        std::thread::scope(|s| {
            let (tx, rx) = std::sync::mpsc::channel();
            for chunk in to_fetch.chunks(to_fetch.len().div_ceil(PULL_FETCH_CONCURRENCY).max(1)) {
                let tx = tx.clone();
                s.spawn(move || {
                    for op in chunk {
                        let r = get_blob(relay, device_keys, user_id, &op.blob_hash);
                        let _ = tx.send((op.user_seq, r));
                    }
                });
            }
            drop(tx);
            for (seq, r) in rx {
                prefetched.insert(seq, r);
            }
        });

        let mut parked_any = false;
        for op in sorted {
            let seq = op.user_seq;
            if op.op_kind == crate::op_log::OpKind::SNAPSHOT {
                // Another device's snapshot. Nothing for a device that is
                // already past bootstrap; the blob is the whole account, so
                // do not even fetch it. The cursor still moves past it.
                stats.ops_skipped_duplicate += 1;
                if seq > cursor {
                    cursor = seq;
                    let conn = db.lock().map_err(|e| PullError::Db(e.to_string()))?;
                    config::set_last_seen_user_seq(&conn, cursor)?;
                }
                continue;
            }
            // ingest_one releases the lock around its own HTTP blob fetch.
            let outcome = ingest_one(
                db,
                user_keys,
                relay,
                device_keys,
                user_id,
                &op,
                prefetched.remove(&op.user_seq),
            )?;
            let advance = match outcome {
                IngestOutcome::Stored => {
                    stats.ops_received += 1;
                    true
                }
                IngestOutcome::DuplicateSkipped => {
                    stats.ops_skipped_duplicate += 1;
                    true
                }
                IngestOutcome::DecryptError => {
                    stats.ops_skipped_decrypt_error += 1;
                    true
                }
                IngestOutcome::NoEpochKey => {
                    // Moves the cursor like any skip, but remembers the
                    // first seq skipped this way: when the key arrives
                    // (rotation.rs `fetch_and_store_epoch_keys`, or a
                    // pairing bundle) the cursor rewinds to it, and these
                    // ops are pulled again instead of lost for good.
                    stats.ops_skipped_decrypt_error += 1;
                    let conn = db.lock().map_err(|e| PullError::Db(e.to_string()))?;
                    note_skipped_for_key(&conn, seq)?;
                    true
                }
                IngestOutcome::MergeFailed => {
                    // The op_log row is stored with a non-null
                    // merge_error. The batch's parked rows are retried
                    // once the whole batch is in (below), and again at
                    // the start of every worker tick.
                    parked_any = true;
                    true
                }
            };
            // Every outcome moves the cursor: the op's row is written
            // either way, so nothing is lost by moving past it. A merge
            // failure used to stop the pass instead, which cost one tick
            // per failed op; a device re-uploading its history after a
            // reset sends dozens that can never merge (edits to pages
            // another device created), and a new device then waited
            // minutes before anything newer arrived (2026-10-16).
            if advance && seq > cursor {
                cursor = seq;
                let conn = db.lock().map_err(|e| PullError::Db(e.to_string()))?;
                config::set_last_seen_user_seq(&conn, cursor)?;
            }
        }

        // An op listed before the op it depends on (an edit before its
        // page's create) failed above and can land now, in sequence order.
        if parked_any {
            let conn = db.lock().map_err(|e| PullError::Db(e.to_string()))?;
            replay_failed_merges(&conn).map_err(PullError::Db)?;
        }

        if !resp.has_more {
            break;
        }
    }
    Ok(stats)
}

#[derive(Debug)]
enum IngestOutcome {
    Stored,
    DuplicateSkipped,
    DecryptError,
    /// No key on this device for the op's epoch (yet). No op_log row is
    /// written, so nothing can replay it: the pull must come back for it.
    NoEpochKey,
    /// The op_log row was written but the domain-table merge failed
    /// (handler returned Err or SkippedMalformed). The row carries a
    /// non-null `merge_error` so `replay_failed_merges` can retry.
    MergeFailed,
}

fn ingest_one(
    db: &Db,
    user_keys: &UserKeys,
    relay: &str,
    device_keys: &DeviceKeys,
    user_id: &str,
    op: &RemoteOp,
    prefetched: Option<Result<Vec<u8>, WireError>>,
) -> Result<IngestOutcome, PullError> {
    // Dedup by user_seq — the relay's monotonic identifier. If we
    // already have a row for this seq (because we uploaded it, or a
    // prior pass landed it), don't re-ingest. Quick lock + release
    // before the slow blob fetch.
    // Same short lock: dedup by user_seq AND resolve the content key for
    // this op's epoch (epoch >= 1 keys live in the DB, so this must happen
    // under the lock, before the lock-free blob fetch/decrypt below).
    // Same short lock: dedup by user_seq AND resolve the content key + the
    // epoch's user-signing pubkey (both from the epoch secret in the DB, so
    // resolve under the lock before the lock-free blob fetch/decrypt below).
    let (already_have, content_key, epoch_sign_pub) = {
        let conn = db.lock().map_err(|e| PullError::Db(e.to_string()))?;
        let have: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM op_log WHERE user_seq = ?)",
                params![op.user_seq],
                |r| r.get::<_, i64>(0).map(|v| v != 0),
            )
            .map_err(|e| PullError::Db(e.to_string()))?;
        let key = crate::sync::epoch::content_master_key_for_epoch(&conn, user_keys, op.epoch)
            .map_err(PullError::Db)?;
        let sign_pub = crate::sync::epoch::user_sign_pub_for_epoch(&conn, user_keys, op.epoch)
            .map_err(PullError::Db)?;
        (have, key, sign_pub)
    };
    if already_have {
        return Ok(IngestOutcome::DuplicateSkipped);
    }
    // No key for this epoch -> this device isn't entitled to read it (e.g.
    // it was revoked before the rotation that produced this epoch). Skip
    // without poisoning the cursor; the op stays unreadable by design.
    let Some(content_key) = content_key else {
        log::warn!(
            "pull: no content key for epoch {} (user_seq={}) — skipping (not entitled)",
            op.epoch,
            op.user_seq
        );
        return Ok(IngestOutcome::NoEpochKey);
    };

    // Fetch + decrypt — NO LOCK during this HTTP call (unless the blob was
    // already prefetched by run_pass's batch fan-out, in which case the
    // wait already happened concurrently with other ops in this batch).
    // Decrypt is CPU only. A decrypt failure means the blob is corrupt or
    // not for us; log and skip rather than poison the cursor.
    let ciphertext = match prefetched {
        Some(Ok(bytes)) => bytes,
        Some(Err(e)) => return Err(e.into()),
        None => get_blob(relay, device_keys, user_id, &op.blob_hash)?,
    };
    let opened = match crate::sync::op_auth::open_authored(&content_key, &ciphertext) {
        Ok(o) => o,
        Err(e) => {
            log::warn!(
                "pull: open failed for user_seq={} blob_hash={} ({e:?}) — skipping",
                op.user_seq,
                op.blob_hash
            );
            return Ok(IngestOutcome::DecryptError);
        }
    };
    let op_id = opened.op_id;
    // Verify per-op authorship (key rotation plan 5 / C1). Authored ops must
    // verify against the epoch's user-signing key (derived locally from our
    // epoch secret). Legacy unsigned ops (pre-plan-5) are accepted as before
    // — they still required the content key to decrypt.
    if let Some(authored) = &opened.authored {
        match &epoch_sign_pub {
            Some(pk) if crate::sync::op_auth::verify_authored(&op_id, authored, &opened.payload, pk) => {}
            _ => {
                log::warn!(
                    "pull: op author verification failed for user_seq={} (epoch {}) — skipping",
                    op.user_seq,
                    op.epoch
                );
                return Ok(IngestOutcome::DecryptError);
            }
        }
    }
    let plaintext = opened.payload;

    // Re-acquire the lock to write op_log + apply the merge.
    let merge_ok = {
        let conn = db.lock().map_err(|e| PullError::Db(e.to_string()))?;
        // Dedup by op_id (content identity) in addition to user_seq. The
        // relay assigns user_seq, so a blob replayed under a fresh user_seq
        // slips past the early user_seq check; op_id is inside the AEAD
        // plaintext and is the op_log PRIMARY KEY, so checking it here makes
        // a replay an explicit no-op instead of a redundant re-merge that
        // would re-run merge side-effects (security audit C1, replay).
        let op_id_str = op_id.to_string();
        let seen: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM op_log WHERE op_id = ?)",
                params![op_id_str],
                |r| r.get::<_, i64>(0).map(|v| v != 0),
            )
            .map_err(|e| PullError::Db(e.to_string()))?;
        if seen {
            return Ok(IngestOutcome::DuplicateSkipped);
        }
        apply_remote_op(&conn, op, &op_id_str, &ciphertext, &plaintext)?
    };
    if merge_ok {
        Ok(IngestOutcome::Stored)
    } else {
        Ok(IngestOutcome::MergeFailed)
    }
}

const SKIPPED_FOR_KEY: &str = "pull_skipped_for_key_from";

/// Remember the lowest user_seq skipped because this device had no key for
/// its epoch.
fn note_skipped_for_key(conn: &Connection, seq: i64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = CASE
           WHEN CAST(value AS INTEGER) > CAST(excluded.value AS INTEGER) THEN excluded.value
           ELSE value END",
        params![SKIPPED_FOR_KEY, seq.to_string()],
    )?;
    Ok(())
}

/// A device just gained one or more epoch keys. If it skipped ops earlier
/// for want of a key, move the pull cursor back to just before the first of
/// them, so the next pass fetches them again. Ops it already holds are not
/// downloaded twice (run_pass filters by user_seq before fetching), so the
/// cost is one listing of the ops since then. Returns whether it rewound.
///
/// Before this, the first pull of a device paired after a key rotation
/// skipped every op of the newer epochs and moved past them for good: the
/// phone showed only the pages written before the first rotation, and
/// waiting a day changed nothing (0.8.3 report, 2026-11-28).
pub fn rewind_for_adopted_keys(conn: &Connection) -> rusqlite::Result<bool> {
    let from: Option<i64> = conn
        .query_row("SELECT value FROM settings WHERE key = ?1", params![SKIPPED_FOR_KEY], |r| r.get::<_, String>(0))
        .optional()?
        .and_then(|v| v.parse().ok());
    let Some(from) = from else { return Ok(false) };
    let cursor: i64 = conn.query_row("SELECT last_seen_user_seq FROM sync_state WHERE id = 1", [], |r| r.get(0)).unwrap_or(0);
    let target = (from - 1).max(0);
    if target < cursor {
        config::set_last_seen_user_seq(conn, target)?;
    }
    conn.execute("DELETE FROM settings WHERE key = ?1", params![SKIPPED_FOR_KEY])?;
    log::info!("pull: an epoch key arrived; cursor {cursor} -> {} to fetch the ops skipped without it", target.min(cursor));
    Ok(true)
}

/// Write the received op into op_log with state='received', then
/// fold the decrypted payload into the local domain tables via
/// `sync::merge::apply`. The op_log row is written FIRST so a merge
/// failure leaves an audit trail with the failure reason stamped
/// into `merge_error`; `replay_failed_merges` retries those rows on
/// every worker tick.
///
/// Returns `Ok(true)` when the merge succeeded (or was skipped for a
/// known-benign reason like stale-HLC / unknown-op), `Ok(false)` when
/// the merge reported a real failure that should hold the pull cursor.
fn apply_remote_op(
    conn: &Connection,
    op: &RemoteOp,
    op_id: &str,
    ciphertext: &[u8],
    plaintext: &[u8],
) -> rusqlite::Result<bool> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    // doc_id_ct on the wire is base64; we store as raw bytes for the
    // existing op_log column. doc_id (plaintext) is unknown receiver-
    // side and stays NULL.
    let doc_id_ct_bytes = base64::Engine::decode(
        &base64::engine::general_purpose::STANDARD,
        &op.doc_id_ct,
    )
    .unwrap_or_default();

    // Extract the op's HLC from the decrypted payload — the sender
    // injected it via op_log/dispatch.rs::OpLogEngine::apply. Absent
    // hlc_ts is treated as 0 (pre-14.17 ops) so merge.rs falls back
    // to "any existing row wins". A bad payload still writes the
    // op_log row but the merge call below will skip it.
    let raw_hlc_ts: i64 = serde_json::from_slice::<serde_json::Value>(plaintext)
        .ok()
        .and_then(|v| v.get("hlc_ts").and_then(|v| v.as_i64()))
        .unwrap_or(0);
    // Bound a relay/peer-controlled HLC. The physical-clock component packs
    // into the high bits (hlc.rs: physical_ms << 16 | logical). A value far
    // in the future would win every LWW comparison forever and permanently
    // block legitimate edits to that row (security audit M2). Demote an
    // implausible timestamp to 0 ("any existing row wins") rather than trust
    // it; 24h of skew is generous for any legitimate device clock.
    const MAX_HLC_SKEW_MS: i64 = 24 * 60 * 60 * 1000;
    let hlc_ts = if raw_hlc_ts < 0 || (raw_hlc_ts >> 16) > now_ms + MAX_HLC_SKEW_MS {
        log::warn!(
            "pull: implausible hlc_ts {} (now_ms {}) for user_seq={} — demoting to 0",
            raw_hlc_ts,
            now_ms,
            op.user_seq
        );
        0
    } else {
        raw_hlc_ts
    };

    // Logged, merged and marked in one write. An op in the log with nothing
    // merged and no error looks finished, and the next pull skips it as a
    // duplicate: the app stopping in between would lose its words. A merge
    // that fails is not an error here, so its row still parks.
    crate::db::at_once(conn, |e| e, || {
        conn.execute(
            "INSERT OR IGNORE INTO op_log (
                 op_id, op_kind, doc_id, doc_id_ct, stream_id,
                 payload_blob, ciphertext,
                 hlc_ts, device_id, state, user_seq,
                 applied_at, created_at
             ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 'received', ?, ?, ?)",
            params![
                op_id,
                op.op_kind,
                doc_id_ct_bytes,
                op.stream_id,
                plaintext,
                ciphertext,
                hlc_ts,
                op.device_id,
                op.user_seq,
                now_ms,
                op.created_at,
            ],
        )?;

        // Fold the decrypted payload into the local domain tables. A
        // hard failure (Err or SkippedMalformed) is recorded in
        // op_log.merge_error so replay_failed_merges can retry; benign
        // outcomes (Applied / SkippedStaleHlc / SkippedUnknownKind /
        // SkippedUnknownOp) clear any prior error and let the cursor
        // advance.
        use crate::sync::merge::MergeOutcome;
        let (merge_ok, err_text): (bool, Option<String>) =
            match crate::sync::merge::apply(conn, &op.op_kind, plaintext) {
                Ok(MergeOutcome::Applied)
                | Ok(MergeOutcome::SkippedStaleHlc)
                | Ok(MergeOutcome::SkippedUnknownKind)
                | Ok(MergeOutcome::SkippedUnknownOp) => (true, None),
                Ok(MergeOutcome::SkippedMalformed) => {
                    let msg = format!(
                        "skipped_malformed (op_kind={}, user_seq={})",
                        op.op_kind, op.user_seq
                    );
                    log::warn!("pull: merge {msg}");
                    (false, Some(msg))
                }
                Err(e) => {
                    let msg = format!(
                        "merge error (op_kind={}, user_seq={}): {e}",
                        op.op_kind, op.user_seq, e = e
                    );
                    log::warn!("pull: {msg}");
                    (false, Some(msg))
                }
            };
        // Stamp / clear merge_error on the row we just inserted. A
        // subsequent successful replay will clear it; a subsequent failure
        // will overwrite with the new message.
        conn.execute(
            "UPDATE op_log SET merge_error = ? WHERE op_id = ?",
            params![err_text, op_id],
        )?;
        Ok(merge_ok)
    })
}

/// Retry every op_log row that previously failed merge. Called at
/// the start of each worker tick so transient failures (e.g. an op
/// arriving before its dependency, a row temporarily locked by a
/// concurrent write) self-heal without manual intervention. Returns
/// the number of rows whose merge_error was cleared on this pass.
pub fn replay_failed_merges(conn: &Connection) -> Result<usize, String> {
    let mut stmt = conn
        // Sequence order, so a parked create is retried before the parked
        // edits that depend on it.
        .prepare("SELECT op_id, op_kind, payload_blob FROM op_log WHERE merge_error IS NOT NULL \
                  ORDER BY user_seq IS NULL, user_seq, hlc_ts, rowid")
        .map_err(|e| e.to_string())?;
    let rows: Vec<(String, String, Vec<u8>)> = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Vec<u8>>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut recovered = 0;
    use crate::sync::merge::MergeOutcome;
    for (op_id, op_kind, payload) in rows {
        let recovered_this = matches!(
            crate::sync::merge::apply(conn, &op_kind, &payload),
            Ok(MergeOutcome::Applied)
                | Ok(MergeOutcome::SkippedStaleHlc)
                | Ok(MergeOutcome::SkippedUnknownKind)
                | Ok(MergeOutcome::SkippedUnknownOp)
        );
        if recovered_this {
            conn.execute(
                "UPDATE op_log SET merge_error = NULL WHERE op_id = ?",
                params![op_id],
            )
            .map_err(|e| e.to_string())?;
            recovered += 1;
        }
    }
    Ok(recovered)
}

#[cfg(test)]
mod one_write_tests {
    use super::*;
    use crate::test_helpers::test_db;

    fn words(conn: &Connection) -> String {
        conn.query_row("SELECT content_json FROM pages WHERE id = 'p'", [], |r| r.get(0)).unwrap()
    }

    fn receive(conn: &Connection) -> rusqlite::Result<bool> {
        let plain = serde_json::json!({"op":"save_page_content","page_id":"p","hlc_ts":20,
            "fields":{"content_json":r#"{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"from the phone"}]}]}"#}})
        .to_string();
        let op = RemoteOp {
            user_seq: 7,
            op_kind: "page_blob".into(),
            stream_id: 1,
            blob_hash: "h".into(),
            device_id: "phone".into(),
            created_at: 0,
            blob_size: 0,
            doc_id_ct: String::new(),
            epoch: 0,
        };
        apply_remote_op(conn, &op, "op-7", b"sealed", plain.as_bytes())
    }

    fn page(conn: &Connection) {
        conn.execute(
            "INSERT INTO pages (id, date, page_number, content_json, created_at, updated_at, hlc_content)
             VALUES ('p','2026-12-27',1,'{\"type\":\"doc\",\"content\":[]}','t','t',10)",
            [],
        )
        .unwrap();
    }

    /// The app can stop anywhere between "received" and "on the page". An op
    /// left in the log with nothing merged and no error looks finished: the
    /// next pull skips it as a duplicate. The failing last write stands in
    /// for the stop.
    #[test]
    fn an_op_is_in_the_log_only_once_it_was_merged() {
        let db = test_db();
        let conn = db.lock().unwrap();
        page(&conn);
        let before = words(&conn);
        conn.execute_batch("CREATE TRIGGER stop BEFORE UPDATE OF merge_error ON op_log BEGIN SELECT RAISE(ABORT, 'stopped'); END;").unwrap();
        assert!(receive(&conn).is_err());
        let logged: i64 = conn.query_row("SELECT COUNT(*) FROM op_log", [], |r| r.get(0)).unwrap();
        assert_eq!(logged, 0, "the next pull must not take it for a duplicate");
        assert_eq!(words(&conn), before);
        conn.execute_batch("DROP TRIGGER stop;").unwrap();
        assert!(receive(&conn).unwrap());
        assert!(words(&conn).contains("from the phone"));
    }

    /// A merge that fails still leaves its op parked, and the retry lands it.
    #[test]
    fn a_failed_merge_is_parked_and_its_words_land_on_the_retry() {
        let db = test_db();
        let conn = db.lock().unwrap();
        page(&conn);
        conn.execute_batch("CREATE TRIGGER full BEFORE UPDATE OF content_json ON pages BEGIN SELECT RAISE(ABORT, 'disk full'); END;").unwrap();
        assert!(!receive(&conn).unwrap());
        let parked: i64 = conn.query_row("SELECT COUNT(*) FROM op_log WHERE merge_error IS NOT NULL", [], |r| r.get(0)).unwrap();
        assert_eq!(parked, 1);
        conn.execute_batch("DROP TRIGGER full;").unwrap();
        assert_eq!(replay_failed_merges(&conn).unwrap(), 1);
        assert!(words(&conn).contains("from the phone"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::envelope::{blob_hash_hex, encrypt_op};
    use crate::sync::keys::{generate_device_keys, generate_seed_phrase, user_keys_from_phrase};
    use crate::test_helpers::test_db;
    use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
    use httpmock::prelude::*;
    use serde_json::json;

    fn fresh_keys() -> (UserKeys, DeviceKeys) {
        let m = generate_seed_phrase();
        (user_keys_from_phrase(&m), generate_device_keys())
    }

    fn active_cfg(server_base: &str) -> SyncConfig {
        SyncConfig {
            relay_url: Some(server_base.to_string()),
            user_id: Some("u".into()),
            device_id: Some("d".into()),
            enrolled_at_ms: Some(1),
            last_seen_user_seq: 0,
            enabled: true,
            last_sync_at_ms: None,
            last_error: None,
        }
    }

    // Copied verbatim from worker.rs's test mod (~906) — enrolls a real
    // sync_state row on `db` so `config::load` returns an active config
    // pointed at the mock relay, rather than hand-building a SyncConfig.
    fn active_db_config(db: &Db, base_url: &str) {
        let conn = db.lock().unwrap();
        crate::sync::config::set_relay_url(&conn, base_url).unwrap();
        crate::sync::config::set_enrollment(&conn, "u", "d", 1).unwrap();
        crate::sync::config::set_enabled(&conn, true).unwrap();
    }

    /// Build + seal a `setting_op` payload under epoch 0, exactly the way
    /// Task 6's bootstrap test seals a snapshot blob. Returns the sealed
    /// ciphertext and its content hash, ready to serve from a mock blob
    /// endpoint and reference from a mock /ops listing.
    fn sealed_setting_op(
        db: &Db,
        uk: &UserKeys,
        dk: &DeviceKeys,
        key: &str,
        value: &str,
    ) -> (Vec<u8>, String) {
        let payload = json!({"op": "set", "key": key, "value": value, "hlc_ts": 1_i64});
        let bytes = serde_json::to_vec(&payload).unwrap();
        let c = db.lock().unwrap();
        let ck = crate::sync::epoch::content_master_key_for_epoch(&c, uk, 0).unwrap().unwrap();
        let sp = crate::sync::epoch::user_sign_priv_for_epoch(&c, uk, 0).unwrap().unwrap();
        let ct = crate::sync::op_auth::seal_authored(&ck, &uuid::Uuid::new_v4(), &bytes, dk, &sp);
        let hash = crate::sync::envelope::blob_hash_hex(&ct);
        (ct, hash)
    }

    // httpmock 0.7.0 (the version vendored here) has no
    // `query_param_missing`. This closes the same gap with a plain
    // matcher function that inspects the raw query pairs: true when the
    // request carries no `stream` param at all. Used to keep "the normal
    // since=0 pull never carries a stream filter" a real assertion rather
    // than an accidental match against the stream=3 listing.
    fn query_lacks_stream(req: &HttpMockRequest) -> bool {
        !req.query_params
            .as_ref()
            .map(|qs| qs.iter().any(|(k, _)| k == "stream"))
            .unwrap_or(false)
    }

    /// Inactive config: the engine stays silent.
    #[test]
    fn pull_pass_is_a_noop_when_config_is_inactive() {
        let db = test_db();
        let (uk, dk) = fresh_keys();
        let cfg = SyncConfig::default();
        let stats = run_pass(&db, &cfg, &uk, &dk).unwrap();
        assert_eq!(stats.batches, 0);
        assert_eq!(stats.ops_fetched, 0);
    }

    /// Happy path: relay serves one op + its blob; we decrypt and
    /// store it as state='received'. The cursor advances to the op's
    /// user_seq.
    #[test]
    fn pull_pass_ingests_one_received_op() {
        let server = MockServer::start();
        let (uk, dk) = fresh_keys();
        let db = test_db();

        // Pretend a peer device emitted this op: encrypt with our
        // content_master_key (single_user mode = same keys across
        // devices), publish to the mock relay's /ops + /blobs.
        let payload = br#"{"op":"create","page_id":"p-1"}"#;
        let op_uuid = uuid::Uuid::new_v4();
        let ciphertext = encrypt_op(&uk.content_master_key, &op_uuid, payload);
        let hash = blob_hash_hex(&ciphertext);

        // bootstrap probes stream 3 first on an empty device; answer it honestly.
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("stream", "3");
            then.status(200).json_body(json!({"ops": [], "has_more": false}));
        });
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops");
            then.status(200).json_body(json!({
                "ops": [{
                    "user_seq": 5,
                    "blob_hash": &hash,
                    "blob_size": ciphertext.len() as i64,
                    "doc_id_ct": B64.encode([7u8; 32]),
                    "op_kind": "page_blob",
                    "stream_id": 1,
                    "device_id": "peer-device",
                    "created_at": 1715000000000_i64
                }],
                "has_more": false
            }));
        });
        server.mock(|when, then| {
            when.method(GET).path(format!("/v1/users/u/blobs/{hash}"));
            then.status(200).body(ciphertext.clone());
        });

        let cfg = active_cfg(&server.base_url());
        let stats = run_pass(&db, &cfg, &uk, &dk).unwrap();
        assert_eq!(stats.ops_fetched, 1);
        assert_eq!(stats.ops_received, 1);

        // op_log carries a 'received' row with the decrypted payload
        // and the relay's user_seq stamped.
        let conn = db.lock().unwrap();
        let (state, user_seq, decrypted, kind): (String, Option<i64>, Vec<u8>, String) = conn
            .query_row(
                "SELECT state, user_seq, payload_blob, op_kind FROM op_log WHERE user_seq = 5",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(state, "received");
        assert_eq!(user_seq, Some(5));
        assert_eq!(decrypted, payload);
        assert_eq!(kind, "page_blob");

        // Cursor advanced.
        let cfg2 = config::load(&conn).unwrap();
        assert_eq!(cfg2.last_seen_user_seq, 5);
    }

    /// A device paired after a key rotation pulls before it holds the newer
    /// epoch's key. It skips those ops, but when the key arrives the cursor
    /// rewinds and the next pass fetches them: they are not lost for good
    /// (0.8.3 report, 2026-11-28: the phone kept only the oldest days).
    #[test]
    fn an_op_skipped_for_a_missing_epoch_key_is_pulled_again_once_the_key_arrives() {
        let server = MockServer::start();
        let (uk, dk) = fresh_keys();
        let db = test_db();
        active_db_config(&db, &server.base_url());

        let es = crate::sync::epoch::generate_epoch_secret();
        let ek = crate::sync::epoch::epoch_keys_from_secret(&es);
        let payload = br#"{"op":"create","page_id":"p-26"}"#;
        let ciphertext = encrypt_op(&ek.content_master_key, &uuid::Uuid::new_v4(), payload);
        let hash = blob_hash_hex(&ciphertext);

        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("stream", "3");
            then.status(200).json_body(json!({"ops": [], "has_more": false}));
        });
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").matches(query_lacks_stream);
            then.status(200).json_body(json!({
                "ops": [{
                    "user_seq": 5, "blob_hash": &hash, "blob_size": ciphertext.len() as i64,
                    "doc_id_ct": B64.encode([7u8; 32]), "op_kind": "page_blob", "stream_id": 1,
                    "device_id": "peer-device", "created_at": 1715000000000_i64, "epoch": 1
                }],
                "has_more": false
            }));
        });
        server.mock(|when, then| {
            when.method(GET).path(format!("/v1/users/u/blobs/{hash}"));
            then.status(200).body(ciphertext.clone());
        });

        let cfg = { let c = db.lock().unwrap(); config::load(&c).unwrap() };
        let stats = run_pass(&db, &cfg, &uk, &dk).unwrap();
        assert_eq!(stats.ops_received, 0, "no key for epoch 1 yet: the op cannot be read");
        {
            let c = db.lock().unwrap();
            assert_eq!(config::load(&c).unwrap().last_seen_user_seq, 5, "the cursor still moves past it");
        }

        // The key arrives (a pairing bundle here; rotation.rs's fetch takes
        // the same rewind).
        {
            let c = db.lock().unwrap();
            assert_eq!(crate::sync::pair::adopt_epoch_secrets(&c, &[(1, es)]).unwrap(), 1);
            assert_eq!(config::load(&c).unwrap().last_seen_user_seq, 4, "rewound to just before the skipped op");
        }

        let cfg = { let c = db.lock().unwrap(); config::load(&c).unwrap() };
        let stats = run_pass(&db, &cfg, &uk, &dk).unwrap();
        assert_eq!(stats.ops_received, 1, "the skipped op lands on the next pass");
        let c = db.lock().unwrap();
        let got: Vec<u8> = c.query_row("SELECT payload_blob FROM op_log WHERE user_seq = 5", [], |r| r.get(0)).unwrap();
        assert_eq!(got, payload);
        assert_eq!(config::load(&c).unwrap().last_seen_user_seq, 5);
    }

    /// An already-known user_seq (e.g. our own committed upload
    /// coming back through pull) is skipped rather than duplicated.
    #[test]
    fn pull_pass_skips_user_seqs_we_already_have() {
        let server = MockServer::start();
        let (uk, dk) = fresh_keys();
        let db = test_db();

        // Pre-seed a committed row at user_seq=5 (simulating one we
        // already uploaded).
        {
            let conn = db.lock().unwrap();
            conn.execute(
                "INSERT INTO op_log (op_id, op_kind, payload_blob, hlc_ts, state, user_seq, applied_at, created_at)
                 VALUES ('pre-existing', 'page_blob', X'00', 0, 'committed', 5, 0, 0)",
                [],
            )
            .unwrap();
        }

        let payload = b"irrelevant - we should skip this one";
        let op_uuid = uuid::Uuid::new_v4();
        let ciphertext = encrypt_op(&uk.content_master_key, &op_uuid, payload);
        let hash = blob_hash_hex(&ciphertext);

        // bootstrap probes stream 3 first on an empty device; answer it honestly.
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("stream", "3");
            then.status(200).json_body(json!({"ops": [], "has_more": false}));
        });
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops");
            then.status(200).json_body(json!({
                "ops": [{
                    "user_seq": 5,
                    "blob_hash": &hash,
                    "blob_size": ciphertext.len() as i64,
                    "doc_id_ct": "AAAA",
                    "op_kind": "page_blob",
                    "stream_id": 1,
                    "device_id": "self",
                    "created_at": 1
                }],
                "has_more": false
            }));
        });

        let cfg = active_cfg(&server.base_url());
        let stats = run_pass(&db, &cfg, &uk, &dk).unwrap();
        assert_eq!(stats.ops_fetched, 1);
        assert_eq!(stats.ops_skipped_duplicate, 1);
        assert_eq!(stats.ops_received, 0);

        let conn = db.lock().unwrap();
        let row_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM op_log WHERE user_seq = 5", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(row_count, 1, "no duplicate row inserted");
    }

    /// A ciphertext encrypted with a different content_master_key (a
    /// non-shizumu byte sequence, an attacker, a wrong-tenant op) is
    /// dropped on the floor rather than poisoning the cursor.
    #[test]
    fn pull_pass_skips_undecryptable_ops() {
        let server = MockServer::start();
        let (uk, dk) = fresh_keys();
        let (other_uk, _) = fresh_keys();
        let db = test_db();

        let bad_ct = encrypt_op(
            &other_uk.content_master_key,
            &uuid::Uuid::new_v4(),
            b"not for us",
        );
        let hash = blob_hash_hex(&bad_ct);

        // bootstrap probes stream 3 first on an empty device; answer it honestly.
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("stream", "3");
            then.status(200).json_body(json!({"ops": [], "has_more": false}));
        });
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops");
            then.status(200).json_body(json!({
                "ops": [{
                    "user_seq": 3,
                    "blob_hash": &hash,
                    "blob_size": bad_ct.len() as i64,
                    "doc_id_ct": "AAAA",
                    "op_kind": "page_blob",
                    "stream_id": 1,
                    "device_id": "rogue",
                    "created_at": 1
                }],
                "has_more": false
            }));
        });
        server.mock(|when, then| {
            when.method(GET).path(format!("/v1/users/u/blobs/{hash}"));
            then.status(200).body(bad_ct.clone());
        });

        let cfg = active_cfg(&server.base_url());
        let stats = run_pass(&db, &cfg, &uk, &dk).unwrap();
        assert_eq!(stats.ops_skipped_decrypt_error, 1);
        assert_eq!(stats.ops_received, 0);

        let conn = db.lock().unwrap();
        let inserted: i64 = conn
            .query_row("SELECT COUNT(*) FROM op_log WHERE user_seq = 3", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(inserted, 0, "undecryptable op must not land in op_log");
    }

    /// `replay_failed_merges` re-runs merge for every op_log row that
    /// carries a non-null `merge_error`, and clears the error on the
    /// rows whose merge now succeeds. This is the S3 fix: the pull
    /// pipeline parks the failed op's row, and the worker
    /// calls `replay_failed_merges` at the start of every tick so a
    /// transient failure (an op arriving before its dependency, a
    /// row temporarily locked by a concurrent write) self-heals.
    ///
    /// Setup: hand-craft two received rows.
    ///   - Row A is a valid `setting_op` whose merge succeeds. We
    ///     stamp it with `merge_error = 'simulated transient'` to
    ///     simulate a prior failed-but-now-recoverable merge.
    ///   - Row B is a `setting_op` with a malformed payload (missing
    ///     the `key` field). It returns `SkippedMalformed`, which the
    ///     replay surface treats as recoverable — there's nothing
    ///     more we can do with it and clearing the error keeps the
    ///     row from being retried forever.
    /// After `replay_failed_merges` both rows should have
    /// `merge_error IS NULL` and the function should return `2`.
    #[test]
    fn replay_failed_merges_clears_errors_on_recoverable_rows() {
        let db = test_db();
        let conn = db.lock().unwrap();

        let payload_a = br#"{"op":"set","key":"replay_marker_a","value":"a","hlc_ts":1}"#;
        let payload_b = br#"{"op":"set","value":"missing-key","hlc_ts":2}"#;

        // Park two rows in 'received' with merge_error populated.
        // payload_b is malformed (no `key`); the merge handler returns
        // SkippedMalformed which the replay surface treats as
        // recoverable (matches the Ok(SkippedMalformed) branch is
        // intentionally absent — only Applied / SkippedStaleHlc /
        // SkippedUnknownKind / SkippedUnknownOp count as recovered).
        // We use this asymmetry below to assert the contract.
        conn.execute(
            "INSERT INTO op_log (op_id, op_kind, payload_blob, hlc_ts, state, applied_at, created_at, merge_error)
             VALUES ('row-a', 'setting_op', ?, 1, 'received', 0, 0, 'simulated transient')",
            rusqlite::params![&payload_a[..]],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO op_log (op_id, op_kind, payload_blob, hlc_ts, state, applied_at, created_at, merge_error)
             VALUES ('row-b', 'setting_op', ?, 2, 'received', 0, 0, 'simulated malformed')",
            rusqlite::params![&payload_b[..]],
        )
        .unwrap();

        let recovered = replay_failed_merges(&conn).expect("replay runs");
        // Row A is the only one whose merge can succeed (Applied).
        // Row B stays parked because SkippedMalformed is not in the
        // recovered set — a malformed payload won't become valid on
        // retry; it stays parked (merge_error kept) for the user /
        // operator to investigate, and the cursor has moved past it.
        assert_eq!(
            recovered, 1,
            "exactly one row should have its merge_error cleared (the valid setting_op)"
        );

        let err_a: Option<String> = conn
            .query_row(
                "SELECT merge_error FROM op_log WHERE op_id = 'row-a'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            err_a.is_none(),
            "row-a's merge_error should be cleared after a successful replay"
        );

        let err_b: Option<String> = conn
            .query_row(
                "SELECT merge_error FROM op_log WHERE op_id = 'row-b'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            err_b.is_some(),
            "row-b stays parked: malformed payload is not recoverable"
        );

        // Domain table picked up row-a's setting.
        let v: String = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'replay_marker_a'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(v, "a");
    }

    /// has_more drives the loop. Two batches → both processed.
    #[test]
    fn pull_pass_follows_has_more_pagination() {
        let server = MockServer::start();
        let (uk, dk) = fresh_keys();
        let db = test_db();

        // Valid create_new_page ops, so the counts below are received ops
        // rather than parked ones.
        let make_op = |seq: i64| {
            let payload = format!(
                r#"{{"op":"create_new_page","page_id":"p-{seq}","fields":{{"date":"2026-05-20","page_number":{seq}}},"hlc_ts":{seq}}}"#
            )
            .into_bytes();
            let uuid = uuid::Uuid::new_v4();
            let ct = encrypt_op(&uk.content_master_key, &uuid, &payload);
            let hash = blob_hash_hex(&ct);
            (seq, ct, hash)
        };
        let (s1, ct1, h1) = make_op(10);
        let (s2, ct2, h2) = make_op(11);

        // bootstrap probes stream 3 first on an empty device; answer it honestly.
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("stream", "3");
            then.status(200).json_body(json!({"ops": [], "has_more": false}));
        });
        server.mock(|when, then| {
            when.method(GET)
                .path("/v1/users/u/ops")
                .query_param("since", "0");
            then.status(200).json_body(json!({
                "ops": [{
                    "user_seq": s1,
                    "blob_hash": &h1,
                    "blob_size": ct1.len() as i64,
                    "doc_id_ct": "AAAA",
                    "op_kind": "page_blob",
                    "stream_id": 1,
                    "device_id": "x",
                    "created_at": 1
                }],
                "has_more": true
            }));
        });
        server.mock(|when, then| {
            when.method(GET)
                .path("/v1/users/u/ops")
                .query_param("since", "10");
            then.status(200).json_body(json!({
                "ops": [{
                    "user_seq": s2,
                    "blob_hash": &h2,
                    "blob_size": ct2.len() as i64,
                    "doc_id_ct": "AAAA",
                    "op_kind": "page_blob",
                    "stream_id": 1,
                    "device_id": "x",
                    "created_at": 2
                }],
                "has_more": false
            }));
        });
        server.mock(|when, then| {
            when.method(GET).path(format!("/v1/users/u/blobs/{h1}"));
            then.status(200).body(ct1.clone());
        });
        server.mock(|when, then| {
            when.method(GET).path(format!("/v1/users/u/blobs/{h2}"));
            then.status(200).body(ct2.clone());
        });

        let cfg = active_cfg(&server.base_url());
        let stats = run_pass(&db, &cfg, &uk, &dk).unwrap();
        assert_eq!(stats.batches, 2);
        assert_eq!(stats.ops_received, 2);
        let conn = db.lock().unwrap();
        assert_eq!(config::load(&conn).unwrap().last_seen_user_seq, 11);
    }

    /// Serve `ops` (seq, payload) as ONE batch from `since=0`, every op a
    /// page_blob (or a page_yjs, for a `yjs_update` payload), and return the
    /// run_pass result.
    fn one_batch_pass(ops: &[(i64, String)]) -> (crate::db::Db, PullStats) {
        let server = MockServer::start();
        let (uk, dk) = fresh_keys();
        let db = test_db();
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("stream", "3");
            then.status(200).json_body(json!({"ops": [], "has_more": false}));
        });
        let mut listed = Vec::new();
        for (seq, payload) in ops {
            let kind = if payload.contains(r#""op":"yjs_update""#) { "page_yjs" } else { "page_blob" };
            let uuid = uuid::Uuid::new_v4();
            let ct = encrypt_op(&uk.content_master_key, &uuid, payload.as_bytes());
            let hash = blob_hash_hex(&ct);
            listed.push(json!({
                "user_seq": seq, "blob_hash": &hash, "blob_size": ct.len() as i64,
                "doc_id_ct": "AAAA", "op_kind": kind, "stream_id": 1,
                "device_id": "x", "created_at": seq
            }));
            server.mock(|when, then| {
                when.method(GET).path(format!("/v1/users/u/blobs/{hash}"));
                then.status(200).body(ct.clone());
            });
        }
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("since", "0");
            then.status(200).json_body(json!({"ops": listed, "has_more": false}));
        });
        let cfg = active_cfg(&server.base_url());
        let stats = run_pass(&db, &cfg, &uk, &dk).unwrap();
        (db, stats)
    }

    fn create_page(seq: i64, id: &str, hlc: i64) -> (i64, String) {
        (seq, format!(
            r#"{{"op":"create_new_page","page_id":"{id}","fields":{{"date":"2026-05-20","page_number":{seq}}},"hlc_ts":{hlc}}}"#))
    }

    fn save_page(seq: i64, id: &str, word: &str, hlc: i64) -> (i64, String) {
        let doc = format!(r#"{{"type":"doc","content":[{{"type":"paragraph","content":[{{"type":"text","text":"{word}"}}]}}]}}"#);
        (seq, serde_json::json!({
            "op": "save_page_content", "page_id": id,
            "fields": {"content_json": doc}, "hlc_ts": hlc
        }).to_string())
    }

    /// An op that can never merge (an edit to a page whose create this
    /// relay never held: what a device re-uploads after a reset, for pages
    /// another device created) must not hold up the ops behind it. Until
    /// 2026-10-16 each one stopped the pass, so a phone's re-uploaded
    /// history of dozens of them cost a fresh laptop one five-second tick
    /// apiece before anything newer arrived; the sync journeys gave up
    /// after forty seconds with the newest line still on the relay.
    #[test]
    fn an_op_that_never_merges_does_not_stop_the_ops_behind_it() {
        let (db, _) = one_batch_pass(&[
            save_page(1, "never-created", "orphan", 1),
            create_page(2, "p-2", 2),
            save_page(3, "p-2", "kept", 3),
        ]);
        let conn = db.lock().unwrap();
        assert_eq!(config::load(&conn).unwrap().last_seen_user_seq, 3,
            "one pass reaches the newest op");
        let content: String = conn.query_row(
            "SELECT content_json FROM pages WHERE id='p-2'", [], |r| r.get(0)).unwrap();
        assert!(content.contains("kept"));
        let parked: Option<String> = conn.query_row(
            "SELECT merge_error FROM op_log WHERE user_seq=1", [], |r| r.get(0)).unwrap();
        assert!(parked.is_some(), "the orphan stays parked for replay, not dropped");
    }

    /// An op that arrives before the op it depends on, in the same pass,
    /// lands in that pass: the batch's parked ops are retried once it has
    /// been ingested, in sequence order.
    #[test]
    fn an_edit_listed_before_its_create_lands_in_the_same_pass() {
        let (db, _) = one_batch_pass(&[
            save_page(1, "p-9", "early", 9),
            create_page(2, "p-9", 2),
        ]);
        let conn = db.lock().unwrap();
        let content: String = conn.query_row(
            "SELECT content_json FROM pages WHERE id='p-9'", [], |r| r.get(0)).unwrap();
        assert!(content.contains("early"));
        let parked: Option<String> = conn.query_row(
            "SELECT merge_error FROM op_log WHERE user_seq=1", [], |r| r.get(0)).unwrap();
        assert!(parked.is_none());
    }

    /// Question 2 of the J5 investigation, settled: a `page_yjs` op listed
    /// before its page's create is NOT dropped. `merge_page_yjs` reports a
    /// missing row as `SkippedMalformed`, which pull.rs parks (merge_error)
    /// rather than counting benign, and the end-of-batch replay folds it in
    /// once the create has landed. Guards that parking: were the missing
    /// row ever reported as a benign skip, the update would be lost.
    #[test]
    fn a_yjs_update_listed_before_its_create_converges_in_the_same_pass() {
        use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
        use yrs::{GetString, ReadTxn, StateVector, Text, Transact, Update, updates::decoder::Decode};
        let doc = yrs::Doc::new();
        let body = doc.get_or_insert_text("body");
        body.insert(&mut doc.transact_mut(), 0, "gannet");
        let update = doc.transact().encode_state_as_update_v2(&StateVector::default());
        let yjs = (1, json!({
            "op": "yjs_update", "page_id": "p-y",
            "fields": {"update": B64.encode(&update)}, "hlc_ts": 9
        }).to_string());
        let (db, _) = one_batch_pass(&[yjs, create_page(2, "p-y", 2)]);
        let conn = db.lock().unwrap();
        let state: Option<Vec<u8>> = conn.query_row(
            "SELECT yjs_state FROM pages WHERE id='p-y'", [], |r| r.get(0)).unwrap();
        let state = state.expect("the early update was folded in once the page existed");
        let got = yrs::Doc::new();
        got.transact_mut().apply_update(Update::decode_v2(&state).unwrap());
        let t = got.get_or_insert_text("body");
        assert_eq!(t.get_string(&got.transact()), "gannet");
        let parked: Option<String> = conn.query_row(
            "SELECT merge_error FROM op_log WHERE user_seq=1", [], |r| r.get(0)).unwrap();
        assert!(parked.is_none(), "replayed, so no longer parked");
    }

    // ──────────────────────────────────────────────────────────────
    // Task 6: bootstrap an empty device from the newest snapshot.
    // ──────────────────────────────────────────────────────────────

    #[test]
    fn an_empty_device_with_cursor_zero_takes_the_newest_snapshot_then_pulls_after_it() {
        let server = MockServer::start();
        let db = test_db();
        active_db_config(&db, &server.base_url());
        let (uk, dk) = crate::sync::test_keys();

        // Build a real snapshot blob from a seeded source db, sealed under epoch 0.
        let src = test_db();
        let (ct, hash) = {
            let c = src.lock().unwrap();
            c.execute("INSERT INTO pages (id, date, page_number, what_matters_now, created_at, updated_at) VALUES ('from-snap','2026-08-22',1,'kept','0','0')", []).unwrap();
            let snap = crate::sync::snapshot::capture(&c, 40).unwrap();
            let bytes = crate::sync::snapshot::encode(&snap).unwrap();
            let ck = crate::sync::epoch::content_master_key_for_epoch(&c, &uk, 0).unwrap().unwrap();
            let sp = crate::sync::epoch::user_sign_priv_for_epoch(&c, &uk, 0).unwrap().unwrap();
            let ct = crate::sync::op_auth::seal_authored(&ck, &uuid::Uuid::new_v4(), &bytes, &dk, &sp);
            let hash = crate::sync::envelope::blob_hash_hex(&ct);
            (ct, hash)
        };

        // Stream 3 listing: two snapshots, newest last.
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("stream", "3");
            then.status(200).json_body(serde_json::json!({"ops": [
                {"user_seq": 10, "blob_hash": "0".repeat(64), "blob_size": 1, "doc_id_ct": "", "op_kind": "snapshot", "stream_id": 3, "device_id": "x", "created_at": 0, "epoch": 0},
                {"user_seq": 40, "blob_hash": hash, "blob_size": ct.len(), "doc_id_ct": "", "op_kind": "snapshot", "stream_id": 3, "device_id": "x", "created_at": 0, "epoch": 0}
            ], "has_more": false}));
        });
        server.mock(|when, then| {
            when.method(GET).path(format!("/v1/users/u/blobs/{hash}"));
            then.status(200).body(ct.clone());
        });
        // The normal pull must resume AFTER the snapshot, not from 0.
        let after = server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("since", "40");
            then.status(200).json_body(serde_json::json!({"ops": [], "has_more": false}));
        });
        let from_zero = server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("since", "0").matches(query_lacks_stream);
            then.status(200).json_body(serde_json::json!({"ops": [], "has_more": false}));
        });

        let cfg = { let c = db.lock().unwrap(); crate::sync::config::load(&c).unwrap() };
        run_pass(&db, &cfg, &uk, &dk).unwrap();

        after.assert();
        assert_eq!(from_zero.hits(), 0, "history before the snapshot is never replayed");
        let c = db.lock().unwrap();
        let focus: String = c.query_row("SELECT what_matters_now FROM pages WHERE id='from-snap'", [], |r| r.get(0)).unwrap();
        assert_eq!(focus, "kept");
        let cursor = crate::sync::config::load(&c).unwrap().last_seen_user_seq;
        assert_eq!(cursor, 40);
    }

    #[test]
    fn a_device_that_pairs_with_only_its_launch_page_takes_the_snapshot() {
        // The app makes today's page at launch, so a device that pairs is
        // never empty; before complete_join cleared that blank page, this
        // pass replayed the account from 0 and `from_zero` was hit
        // (two-device runs, 2026-10-16: a fresh laptop at seq 4930 of 5581
        // after four minutes).
        let server = MockServer::start();
        let db = test_db();
        let (uk, dk) = crate::sync::test_keys();
        {
            let c = db.lock().unwrap();
            c.execute(
                "INSERT INTO pages (id, date, page_number, content_json, created_at, updated_at) VALUES ('launch','2026-10-16',1,?1,'0','0')",
                [r#"{"type":"doc","content":[{"type":"paragraph","attrs":{"pinId":null}}]}"#],
            ).unwrap();
            crate::sync::config::set_relay_url(&c, &server.base_url()).unwrap();
            crate::sync::snapshot::complete_join(&c, "u", "d", 1, true).unwrap();
        }

        let src = test_db();
        let (ct, hash) = {
            let c = src.lock().unwrap();
            c.execute("INSERT INTO pages (id, date, page_number, what_matters_now, created_at, updated_at) VALUES ('from-snap','2026-08-22',1,'kept','0','0')", []).unwrap();
            let snap = crate::sync::snapshot::capture(&c, 40).unwrap();
            let bytes = crate::sync::snapshot::encode(&snap).unwrap();
            let ck = crate::sync::epoch::content_master_key_for_epoch(&c, &uk, 0).unwrap().unwrap();
            let sp = crate::sync::epoch::user_sign_priv_for_epoch(&c, &uk, 0).unwrap().unwrap();
            let ct = crate::sync::op_auth::seal_authored(&ck, &uuid::Uuid::new_v4(), &bytes, &dk, &sp);
            let hash = crate::sync::envelope::blob_hash_hex(&ct);
            (ct, hash)
        };
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("stream", "3");
            then.status(200).json_body(serde_json::json!({"ops": [
                {"user_seq": 40, "blob_hash": hash, "blob_size": ct.len(), "doc_id_ct": "", "op_kind": "snapshot", "stream_id": 3, "device_id": "x", "created_at": 0, "epoch": 0}
            ], "has_more": false}));
        });
        server.mock(|when, then| {
            when.method(GET).path(format!("/v1/users/u/blobs/{hash}"));
            then.status(200).body(ct.clone());
        });
        let after = server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("since", "40");
            then.status(200).json_body(serde_json::json!({"ops": [], "has_more": false}));
        });
        let from_zero = server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("since", "0").matches(query_lacks_stream);
            then.status(200).json_body(serde_json::json!({"ops": [], "has_more": false}));
        });

        let cfg = { let c = db.lock().unwrap(); crate::sync::config::load(&c).unwrap() };
        run_pass(&db, &cfg, &uk, &dk).unwrap();

        assert_eq!(from_zero.hits(), 0, "a paired device does not replay the account from 0");
        after.assert();
        let c = db.lock().unwrap();
        let focus: String = c.query_row("SELECT what_matters_now FROM pages WHERE id='from-snap'", [], |r| r.get(0)).unwrap();
        assert_eq!(focus, "kept");
        assert_eq!(crate::sync::config::load(&c).unwrap().last_seen_user_seq, 40);
    }

    #[test]
    fn a_corrupt_snapshot_falls_back_to_op_replay() {
        // A snapshot blob that fails to open (tampered, wrong key, garbage
        // bytes) must not strand the device: every op is individually
        // authenticated, so falling back to plain op replay from 0 is never
        // worse than trusting a snapshot that didn't verify. bootstrap logs
        // and returns Ok(None) instead of propagating the open/decode error,
        // exactly like the missing-content-key branch.
        let server = MockServer::start();
        let db = test_db();
        active_db_config(&db, &server.base_url());
        let (uk, dk) = crate::sync::test_keys();

        let hash = "c".repeat(64);
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("stream", "3");
            then.status(200).json_body(serde_json::json!({"ops": [
                {"user_seq": 40, "blob_hash": hash, "blob_size": 9, "doc_id_ct": "", "op_kind": "snapshot", "stream_id": 3, "device_id": "x", "created_at": 0, "epoch": 0}
            ], "has_more": false}));
        });
        server.mock(|when, then| {
            when.method(GET).path(format!("/v1/users/u/blobs/{hash}"));
            then.status(200).body("garbage-not-a-real-sealed-blob");
        });
        let from_zero = server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("since", "0").matches(query_lacks_stream);
            then.status(200).json_body(serde_json::json!({"ops": [], "has_more": false}));
        });

        let cfg = { let c = db.lock().unwrap(); crate::sync::config::load(&c).unwrap() };
        run_pass(&db, &cfg, &uk, &dk).expect("a bad snapshot must not fail the whole pull pass");

        assert_eq!(from_zero.hits(), 1, "the fallback IS the normal since=0 replay now");
        let c = db.lock().unwrap();
        let cursor = crate::sync::config::load(&c).unwrap().last_seen_user_seq;
        assert_eq!(cursor, 0, "nothing after 0 was ever offered, so the loop leaves it there");
    }

    #[test]
    fn a_device_with_writing_never_bootstraps_from_a_snapshot() {
        // Reason this is the right "nothing happens": applying a snapshot
        // over existing rows would be an unruled merge. The op path is the
        // only one allowed to touch a non-empty device.
        let server = MockServer::start();
        let db = test_db();
        active_db_config(&db, &server.base_url());
        { let c = db.lock().unwrap();
          c.execute("INSERT INTO pages (id, date, page_number, what_matters_now, created_at, updated_at) VALUES ('mine','2026-08-01',1,'my own focus','0','0')", []).unwrap(); }
        let (uk, dk) = crate::sync::test_keys();
        let stream3 = server.mock(|when, then| { when.method(GET).query_param("stream", "3"); then.status(500); });
        server.mock(|when, then| { when.method(GET).path("/v1/users/u/ops"); then.status(200).json_body(serde_json::json!({"ops": [], "has_more": false})); });
        let cfg = { let c = db.lock().unwrap(); crate::sync::config::load(&c).unwrap() };
        run_pass(&db, &cfg, &uk, &dk).unwrap();
        assert_eq!(stream3.hits(), 0);
    }

    #[test]
    fn snapshot_ops_in_the_normal_stream_are_skipped_without_fetching_the_blob() {
        // Every device sees every other device's snapshots in its pull. They
        // carry nothing a non-empty device can use, and each is the whole
        // account — fetching them would cost more than the ops they summarise.
        let server = MockServer::start();
        let db = test_db();
        active_db_config(&db, &server.base_url());
        { let c = db.lock().unwrap();
          c.execute("INSERT INTO pages (id, date, page_number, what_matters_now, created_at, updated_at) VALUES ('mine','2026-08-01',1,'my own focus','0','0')", []).unwrap(); }
        let (uk, dk) = crate::sync::test_keys();
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("since", "0");
            then.status(200).json_body(serde_json::json!({"ops": [
                {"user_seq": 5, "blob_hash": "a".repeat(64), "blob_size": 9, "doc_id_ct": "", "op_kind": "snapshot", "stream_id": 3, "device_id": "x", "created_at": 0, "epoch": 0}
            ], "has_more": false}));
        });
        server.mock(|when, then| { when.method(GET).path("/v1/users/u/ops").query_param("since", "5"); then.status(200).json_body(serde_json::json!({"ops": [], "has_more": false})); });
        let blob = server.mock(|when, then| { when.method(GET).path_matches(Regex::new("/blobs/").unwrap()); then.status(200).body("x"); });
        let cfg = { let c = db.lock().unwrap(); crate::sync::config::load(&c).unwrap() };
        run_pass(&db, &cfg, &uk, &dk).unwrap();
        assert_eq!(blob.hits(), 0);
        let c = db.lock().unwrap();
        assert_eq!(crate::sync::config::load(&c).unwrap().last_seen_user_seq, 5, "the cursor still advances past it");
    }

    // ──────────────────────────────────────────────────────────────
    // Task 7: fetch a batch's blobs in parallel.
    // ──────────────────────────────────────────────────────────────

    #[test]
    fn blobs_of_one_batch_are_fetched_concurrently() {
        use std::time::{Duration, Instant};
        let server = MockServer::start();
        let db = test_db();
        active_db_config(&db, &server.base_url());
        let (uk, dk) = crate::sync::test_keys();
        // bootstrap probes stream 3 first on an empty device; answer it honestly.
        server.mock(|when, then| {
            when.method(GET).path("/v1/users/u/ops").query_param("stream", "3");
            then.status(200).json_body(json!({"ops": [], "has_more": false}));
        });
        // 12 tiny setting ops, each blob served with a 150 ms delay.
        let mut ops = Vec::new();
        for i in 1..=12 {
            let (ct, hash) = sealed_setting_op(&db, &uk, &dk, &format!("k{i}"), "v");
            server.mock(|when, then| {
                when.method(GET).path(format!("/v1/users/u/blobs/{hash}"));
                then.status(200).delay(Duration::from_millis(150)).body(ct);
            });
            ops.push(serde_json::json!({"user_seq": i, "blob_hash": hash, "blob_size": 1, "doc_id_ct": "", "op_kind": "setting_op", "stream_id": 0, "device_id": "x", "created_at": 0, "epoch": 0}));
        }
        server.mock(|when, then| { when.method(GET).path("/v1/users/u/ops").query_param("since", "0"); then.status(200).json_body(serde_json::json!({"ops": ops, "has_more": false})); });
        server.mock(|when, then| { when.method(GET).path("/v1/users/u/ops").query_param("since", "12"); then.status(200).json_body(serde_json::json!({"ops": [], "has_more": false})); });
        let cfg = { let c = db.lock().unwrap(); crate::sync::config::load(&c).unwrap() };

        let t0 = Instant::now();
        let stats = run_pass(&db, &cfg, &uk, &dk).unwrap();
        let took = t0.elapsed();
        assert_eq!(stats.ops_received, 12);
        // Sequential would be ≥ 12 × 150 ms = 1.8 s. Six-wide is ~2 rounds.
        // timing is the contract here; a process-global in-flight counter was
        // tried and rejected because parallel tests share it (see worker.rs
        // FIRST_PULL_DONE).
        assert!(took < Duration::from_millis(1200), "took {took:?}; blobs were not fetched in parallel");
    }
}
