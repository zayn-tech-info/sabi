-- Each inbound message is answered exactly once, by whichever path gets to it first: the fast
-- path (started by the webhook) or the queue (a safety net). claimed_at = when one of them
-- started on it; done_at = when it was answered.
ALTER TABLE messages ADD COLUMN claimed_at INTEGER;
ALTER TABLE messages ADD COLUMN done_at INTEGER;
