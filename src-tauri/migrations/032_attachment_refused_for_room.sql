-- An attachment the relay refused because the account had no room left
-- for it (429 quota_exceeded or 413 storage_cap_exceeded).
--
-- The 3 Dec buyer cycle (docs/payments.md, finding 2): the refusal was
-- only logged, the row backed off and the pill said "synced", so the
-- writer believed the file was on their other devices. The worker keeps
-- sync in its "full" error while any synced file still waits with this
-- set, and the upload that records the file's object clears it.
ALTER TABLE attachments ADD COLUMN upload_refused_for_room INTEGER NOT NULL DEFAULT 0;
