-- Web chat (/try) sessions. The browser keeps a random session id; only its SHA-256 is stored,
-- so a database leak can't be used to read someone's chat. A web user has users.wa_id = NULL.
CREATE TABLE web_sessions (
  id_hash       TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL
);
CREATE INDEX web_sessions_user ON web_sessions (user_id);
