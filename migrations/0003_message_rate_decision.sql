-- Remembers the spam-limit decision for each incoming message, so a retry reuses it
-- instead of counting the message again: allowed | notice | blocked.
ALTER TABLE messages ADD COLUMN rate_decision TEXT;
