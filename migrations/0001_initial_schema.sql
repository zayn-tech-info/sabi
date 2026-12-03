-- Sabi database schema (SABI_PLAN.md Section 4.4). This folder is the single source of truth for the schema.
-- Times are INTEGER unix milliseconds. Deleting a user deletes all their rows (ON DELETE CASCADE),
-- which is what "Sabi, delete my data" (ISSUE-17) uses.

-- One row per WhatsApp (or web chat) user.
CREATE TABLE users (
  id             TEXT PRIMARY KEY,
  wa_id          TEXT UNIQUE,                 -- WhatsApp id (phone number). NULL for web chat users.
  display_name   TEXT,
  language       TEXT,                        -- pcm (Pidgin) | en | yo
  prefers_voice  INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  last_seen_at   INTEGER
);

-- Solana wallets a user linked. verified = 1 when proven with a Phantom signature, 0 when pasted.
CREATE TABLE wallets (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address     TEXT NOT NULL,
  verified    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  UNIQUE (user_id, address)
);

-- Messages in and out. wa_message_id is UNIQUE so a message WhatsApp delivers twice is only handled once.
CREATE TABLE messages (
  id             TEXT PRIMARY KEY,
  wa_message_id  TEXT UNIQUE,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  direction      TEXT NOT NULL,              -- in | out
  kind           TEXT NOT NULL,              -- text | audio | interactive
  text           TEXT,
  created_at     INTEGER NOT NULL
);
CREATE INDEX idx_messages_user_created ON messages (user_id, created_at);

-- One-time links (connect wallet, swap, send). Only a hash of the token is stored.
CREATE TABLE actions (
  id            TEXT PRIMARY KEY,
  token_hash    TEXT NOT NULL UNIQUE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,               -- connect | swap | send
  payload_json  TEXT NOT NULL DEFAULT '{}',
  status        TEXT NOT NULL DEFAULT 'pending', -- pending | opened | signed | submitted | confirmed | failed | expired
  expires_at    INTEGER NOT NULL,
  tx_signature  TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX idx_actions_user ON actions (user_id);

-- Naira price alerts (stretch S1).
CREATE TABLE alerts (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_ref          TEXT NOT NULL,
  direction          TEXT NOT NULL,          -- above | below
  target_ngn         REAL NOT NULL,
  active             INTEGER NOT NULL DEFAULT 1,
  last_triggered_at  INTEGER,
  created_at         INTEGER NOT NULL
);
CREATE INDEX idx_alerts_active ON alerts (active);

-- Simple analytics for the demo and README (no phone numbers or secrets in props).
CREATE TABLE events (
  id          TEXT PRIMARY KEY,
  user_id     TEXT REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  props_json  TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_events_name_created ON events (name, created_at);
