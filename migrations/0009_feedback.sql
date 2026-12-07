-- Tester feedback from the /feedback page (ISSUE-16). Only what the person types: no phone
-- number, IP address or user id, so nothing links it to a chat.
CREATE TABLE feedback (
  id             TEXT PRIMARY KEY,
  created_at     INTEGER NOT NULL,
  rating         INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  tried_json     TEXT NOT NULL DEFAULT '[]',
  problems       TEXT,
  wish           TEXT,
  new_to_crypto  INTEGER,
  name           TEXT,
  quote_ok       INTEGER NOT NULL DEFAULT 0,
  lang           TEXT
);
CREATE INDEX idx_feedback_created ON feedback (created_at);
