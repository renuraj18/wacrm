-- ============================================================
-- 073_broadcast_retry_controls.sql — limits for "Retry failed".
--
-- broadcast_recipients.retry_count  how many times a failed recipient
--                                   has been retried (capped per retry).
-- broadcasts.last_retry_at          when the last retry pass started, so
--                                   a cooldown can stop back-to-back
--                                   retries that trip Meta's rate limit.
--
-- The app works without this migration (no per-number cap or cooldown);
-- running it turns those limits on.
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE broadcast_recipients
  ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0;

ALTER TABLE broadcasts
  ADD COLUMN IF NOT EXISTS last_retry_at timestamptz;
