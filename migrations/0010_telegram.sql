-- Telegram (issues #46-#48): a user can be reached on Telegram by their private chat id.
-- NULL for WhatsApp and web chat users. One Sabi user per Telegram chat.
ALTER TABLE users ADD COLUMN tg_id TEXT;
CREATE UNIQUE INDEX idx_users_tg_id ON users (tg_id);
