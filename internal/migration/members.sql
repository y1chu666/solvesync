CREATE TABLE member_tokens (
 token_hash TEXT PRIMARY KEY,
 game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL,
 UNIQUE(game_id,user_id)
);
CREATE TABLE member_sessions (
 session_hash TEXT PRIMARY KEY,
 game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL,
 token_hash TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 kind TEXT NOT NULL
);
CREATE INDEX member_expiry ON member_sessions(expires_at);
CREATE INDEX member_game ON member_sessions(game_id);
CREATE TRIGGER adjust_member_expiry AFTER UPDATE OF finish ON games
WHEN NEW.finish <> OLD.finish
BEGIN
 UPDATE member_sessions SET expires_at=CASE WHEN NEW.finish>0 THEN NEW.finish ELSE unixepoch() END+7200
 WHERE game_id=NEW.id AND kind='contest' AND expires_at>unixepoch();
END;
