
 CREATE TABLE IF NOT EXISTS managers(name TEXT PRIMARY KEY, salt TEXT, digest BLOB, enabled INTEGER DEFAULT 1);
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, manager TEXT, expires INTEGER);
 CREATE TABLE IF NOT EXISTS audit(at INTEGER, actor TEXT, action TEXT, target TEXT);
CREATE TABLE IF NOT EXISTS single_links(game TEXT,member TEXT,digest TEXT UNIQUE,sealed BLOB,PRIMARY KEY(game,member)); CREATE TABLE IF NOT EXISTS saved_links(game TEXT,member TEXT,sealed BLOB,PRIMARY KEY(game,member));
 CREATE TABLE IF NOT EXISTS games(id TEXT PRIMARY KEY,owner TEXT,title TEXT,team TEXT,start INTEGER,finish INTEGER,raw BLOB);
CREATE TABLE IF NOT EXISTS agent_devices(device TEXT PRIMARY KEY,game TEXT,member INTEGER,digest TEXT,epoch TEXT);
 CREATE TABLE IF NOT EXISTS agent_codes(code TEXT PRIMARY KEY, device TEXT UNIQUE,expires INTEGER);
CREATE TABLE IF NOT EXISTS oauth_clients(id TEXT PRIMARY KEY,issuer TEXT,redirects BLOB);
CREATE TABLE IF NOT EXISTS oauth_codes(digest TEXT PRIMARY KEY,device TEXT,issuer TEXT,client TEXT,redirect TEXT,challenge TEXT,expires INTEGER);
CREATE TABLE IF NOT EXISTS oauth_sessions(device TEXT PRIMARY KEY,issuer TEXT,client TEXT,access TEXT UNIQUE,refresh TEXT UNIQUE,expires INTEGER,deadline INTEGER);
