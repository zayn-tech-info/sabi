-- Keep the WhatsApp media id of incoming voice notes (valid 7 days), so a recording can be
-- transcribed again with other settings (e.g. the Yoruba test).
ALTER TABLE messages ADD COLUMN media_id TEXT;
