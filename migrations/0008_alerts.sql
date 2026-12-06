-- Naira price alerts (ISSUE-15). token_ref is "cg:<coingecko id>" for listed coins or
-- "sol:<mint>" for other Solana tokens. An alert fires once, then active = 0; it also stops
-- after expires_at (30 days).
ALTER TABLE alerts ADD COLUMN token_name TEXT;
ALTER TABLE alerts ADD COLUMN symbol TEXT;
ALTER TABLE alerts ADD COLUMN created_price_ngn REAL;
ALTER TABLE alerts ADD COLUMN expires_at INTEGER;
-- How the alert reached the user: text | template | stored | failed.
ALTER TABLE alerts ADD COLUMN sent_via TEXT;
CREATE INDEX idx_alerts_user_active ON alerts (user_id, active);
