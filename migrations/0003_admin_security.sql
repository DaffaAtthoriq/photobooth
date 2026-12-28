CREATE TABLE admin_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE TABLE admin_login_windows (window_id INTEGER PRIMARY KEY, attempts INTEGER NOT NULL);
