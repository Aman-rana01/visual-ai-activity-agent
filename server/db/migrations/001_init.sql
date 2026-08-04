CREATE TABLE IF NOT EXISTS sessions (
  id                TEXT PRIMARY KEY,
  started_at        TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at          TEXT,
  user_agent        TEXT,
  extension_version TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id         TEXT PRIMARY KEY,
  session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
  ts         TEXT NOT NULL,
  type       TEXT NOT NULL,
  url        TEXT,
  meta       TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);

CREATE TABLE IF NOT EXISTS activities (
  id             TEXT PRIMARY KEY,
  session_id     TEXT REFERENCES sessions(id) ON DELETE CASCADE,
  ts             TEXT NOT NULL,
  url            TEXT NOT NULL,
  origin         TEXT NOT NULL,
  path           TEXT,
  title          TEXT,
  dwell_ms       INTEGER NOT NULL DEFAULT 0,
  capture_reason TEXT,
  category       TEXT,
  summary        TEXT,
  app            TEXT,
  confidence     REAL,
  analyzer       TEXT
);
CREATE INDEX IF NOT EXISTS idx_activities_ts ON activities(ts);
CREATE INDEX IF NOT EXISTS idx_activities_origin ON activities(origin);

CREATE TABLE IF NOT EXISTS screenshots (
  id                TEXT PRIMARY KEY,
  activity_id       TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  sha256            TEXT NOT NULL,
  width             INTEGER NOT NULL,
  height            INTEGER NOT NULL,
  bytes             INTEGER NOT NULL,
  redacted_regions  INTEGER NOT NULL DEFAULT 0,
  image             BLOB
);
