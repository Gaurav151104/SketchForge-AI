-- Projects and versions stay in the browser. The server keeps only job inputs,
-- results and the event log needed to resume progress streams.

CREATE TABLE assets (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('sketch', 'mask', 'result')),
  sha256      TEXT NOT NULL CHECK (length(sha256) = 64),
  path        TEXT NOT NULL,                       -- relative to STORAGE_DIR
  mime        TEXT NOT NULL,
  width       INTEGER NOT NULL CHECK (width > 0),
  height      INTEGER NOT NULL CHECK (height > 0),
  bytes       INTEGER NOT NULL CHECK (bytes > 0),
  created_at  INTEGER NOT NULL,                    -- epoch ms
  UNIQUE (kind, sha256)
);

CREATE TABLE jobs (
  id               TEXT PRIMARY KEY,
  type             TEXT NOT NULL CHECK (type IN ('generate', 'edit')),
  status           TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled')),
  provider         TEXT NOT NULL,
  prompt           TEXT NOT NULL CHECK (length(prompt) BETWEEN 1 AND 1000),
  negative_prompt  TEXT CHECK (negative_prompt IS NULL OR length(negative_prompt) <= 1000),
  params           TEXT NOT NULL DEFAULT '{}',     -- JSON: seed, steps, strength
  input_asset_id   TEXT NOT NULL REFERENCES assets(id),
  mask_asset_id    TEXT REFERENCES assets(id),
  result_asset_id  TEXT REFERENCES assets(id) ON DELETE SET NULL,
  client_ref       TEXT CHECK (client_ref IS NULL OR length(client_ref) <= 200),
  decision         TEXT CHECK (decision IN ('accepted', 'discarded')),
  progress         REAL NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 1),
  attempts         INTEGER NOT NULL DEFAULT 0,
  max_attempts     INTEGER NOT NULL DEFAULT 2,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  retry_of         TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  error_code       TEXT,
  error_message    TEXT,
  error_retryable  INTEGER,
  created_at       INTEGER NOT NULL,
  started_at       INTEGER,
  finished_at      INTEGER,
  CHECK ((type = 'edit') = (mask_asset_id IS NOT NULL)),
  CHECK (decision IS NULL OR status = 'succeeded')
);
CREATE INDEX jobs_queue ON jobs (status, created_at);
CREATE INDEX jobs_client ON jobs (client_ref, created_at DESC);
CREATE INDEX jobs_input ON jobs (input_asset_id);
CREATE INDEX jobs_mask ON jobs (mask_asset_id);
CREATE INDEX jobs_result ON jobs (result_asset_id);

CREATE TABLE job_events (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,  -- SSE event id
  job_id      TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  data        TEXT NOT NULL,                      -- JSON
  created_at  INTEGER NOT NULL
);
CREATE INDEX job_events_job ON job_events (job_id, seq);
