-- Telegram groups (#52): a group Sabi is in is one "user" row (tg_id = the group's chat id, which
-- is negative, so it never matches a person). Its messages are only the ones that tagged Sabi, and
-- Sabi's replies. Removing Sabi from the group deletes the row and, by cascade, all of that.
ALTER TABLE users ADD COLUMN is_group INTEGER NOT NULL DEFAULT 0;
