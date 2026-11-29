-- Relay objects an un-sync could not delete, kept until the relay takes
-- the delete (0.8.4; beta-launch.md, known-unfixed: "a failed relay
-- DELETE on un-sync leaks the object, no retry, no GC").
--
-- attachment_set_sync forgets the object the moment the writer turns sync
-- off (object_key goes NULL, the revocation op is emitted), then asks the
-- relay to delete it. When that call failed, or no relay could be reached
-- at all, nothing remembered the object and the relay kept it for good.
-- The worker's tick retries what is owed here, with the upload's backoff.
CREATE TABLE IF NOT EXISTS relay_deletes_owed (
    object_key TEXT PRIMARY KEY,
    blob_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    retry_at_ms INTEGER NOT NULL DEFAULT 0
);
