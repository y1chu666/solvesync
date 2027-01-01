
CREATE TABLE IF NOT EXISTS roster_order (name TEXT PRIMARY KEY, position INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS users (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT UNIQUE NOT NULL,
	role TEXT NOT NULL,
	token_hash TEXT UNIQUE,
	active INTEGER NOT NULL DEFAULT 1,
	created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS challenges (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	category TEXT NOT NULL,
	title TEXT NOT NULL,
	source TEXT NOT NULL DEFAULT 'manual',
	archived INTEGER NOT NULL DEFAULT 0,
	solved_by INTEGER DEFAULT NULL,
	solved_at INTEGER NOT NULL DEFAULT 0,
	created_at INTEGER NOT NULL DEFAULT 0,
	updated_at INTEGER NOT NULL DEFAULT 0,
	UNIQUE(category, title)
);
CREATE TABLE IF NOT EXISTS claims (
	challenge_id INTEGER NOT NULL,
	user_id INTEGER NOT NULL,
	created_at INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY(challenge_id, user_id)
);
CREATE TABLE IF NOT EXISTS agent_claims (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL,
 category TEXT NOT NULL,
 title TEXT NOT NULL,
 challenge_id INTEGER,
 started INTEGER NOT NULL,
 solved INTEGER NOT NULL DEFAULT 0,
 UNIQUE(user_id,category,title)
);
CREATE INDEX IF NOT EXISTS agent_claim_target ON agent_claims(challenge_id);
CREATE TRIGGER IF NOT EXISTS clear_agent_member AFTER UPDATE OF active ON users WHEN NEW.active=0
BEGIN DELETE FROM agent_claims WHERE user_id=NEW.id; END;
CREATE TRIGGER IF NOT EXISTS clear_agent_target AFTER DELETE ON challenges
BEGIN DELETE FROM agent_claims WHERE challenge_id=OLD.id; END;
CREATE TRIGGER IF NOT EXISTS clear_agent_reopen AFTER UPDATE OF solved_by ON challenges WHEN NEW.solved_by IS NULL
BEGIN DELETE FROM agent_claims WHERE challenge_id=NEW.id; END;
CREATE TRIGGER IF NOT EXISTS clear_agent_release AFTER DELETE ON claims
WHEN EXISTS(SELECT 1 FROM challenges WHERE id=OLD.challenge_id AND solved_by IS NULL)
BEGIN DELETE FROM agent_claims WHERE user_id=OLD.user_id AND challenge_id=OLD.challenge_id; END;
CREATE TABLE IF NOT EXISTS events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	type TEXT NOT NULL,
	challenge_id INTEGER NOT NULL DEFAULT 0,
	actor TEXT NOT NULL DEFAULT '',
	category TEXT NOT NULL DEFAULT '',
	title TEXT NOT NULL DEFAULT '',
	created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS activity_order ON events(created_at DESC,id DESC)
WHERE type IN ('solved','reopened');
CREATE TABLE IF NOT EXISTS meta (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS revoke_sessions AFTER UPDATE OF token_hash ON users
BEGIN
 INSERT OR REPLACE INTO meta(key,value) VALUES('revoked-' || NEW.id,NEW.token_hash);
END;
