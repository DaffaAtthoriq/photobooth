-- Picute Studio Cloudflare schema.
-- Apply with: wrangler d1 migrations apply picute --remote

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    slug TEXT NOT NULL UNIQUE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS strips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    layout_type TEXT NOT NULL DEFAULT '3-vertical',
    storage_key TEXT NOT NULL UNIQUE,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    slots_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_strips_category_id ON strips(category_id);
CREATE INDEX IF NOT EXISTS idx_strips_created_at ON strips(created_at);

INSERT OR IGNORE INTO categories (name, slug, sort_order) VALUES
    ('Umum', 'umum', 0),
    ('Seasonal', 'seasonal', 1),
    ('Cute & Love', 'cute-love', 2),
    ('Playful', 'playful', 3),
    ('Aesthetic', 'aesthetic', 4);
