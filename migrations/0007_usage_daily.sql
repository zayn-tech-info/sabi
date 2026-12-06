-- Claude tokens used per user per day (UTC), for the daily cap (DAILY_TOKEN_CAP) and /admin/stats.
-- input_tokens counts new input and cache writes; cache reads are cheap and not counted.
CREATE TABLE usage_daily (
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day            TEXT NOT NULL,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  calls          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX usage_daily_day ON usage_daily (day);
