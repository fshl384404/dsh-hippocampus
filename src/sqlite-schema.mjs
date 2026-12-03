export const SCHEMA_VERSION = 1

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  said_at INTEGER NOT NULL,
  at INTEGER,
  speaker TEXT,
  authority TEXT,
  base_weight REAL,
  always_recall INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'memory',
  data TEXT,
  conversation TEXT,
  created_at INTEGER,
  updated_at INTEGER,
  last_access_at INTEGER,
  access_count INTEGER NOT NULL DEFAULT 0,
  cold INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_memories_said ON memories(said_at DESC);
CREATE INDEX IF NOT EXISTS idx_memories_conv ON memories(conversation, said_at DESC);
CREATE INDEX IF NOT EXISTS idx_memories_pin ON memories(always_recall, said_at DESC);

CREATE TABLE IF NOT EXISTS memory_tokens (
  token TEXT NOT NULL,
  memory_id TEXT NOT NULL,
  PRIMARY KEY (token, memory_id)
);
CREATE INDEX IF NOT EXISTS idx_tokens_token ON memory_tokens(token);

CREATE TABLE IF NOT EXISTS embeddings (
  memory_id TEXT PRIMARY KEY,
  model TEXT,
  dim INTEGER,
  vector BLOB,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS views (
  id TEXT PRIMARY KEY,
  range_start INTEGER,
  range_end INTEGER,
  summary TEXT,
  keywords TEXT,
  embedding BLOB,
  created_at INTEGER,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS view_memories (
  view_id TEXT NOT NULL,
  memory_id TEXT NOT NULL,
  PRIMARY KEY (view_id, memory_id)
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
`
