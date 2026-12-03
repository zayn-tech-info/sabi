-- Fixed-window rate limits (e.g. key "user:<id>": 20 messages per 5 minutes).
CREATE TABLE rate_limits (
  key           TEXT PRIMARY KEY,
  window_start  INTEGER NOT NULL,
  count         INTEGER NOT NULL
);
