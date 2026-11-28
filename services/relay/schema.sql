PRAGMA foreign_keys = ON;

-- One row per paired device. A TV's tv_id is its own id.
-- pub_key is an uncompressed P-256 point, base64url, 65 bytes.
CREATE TABLE IF NOT EXISTS devices (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('tv', 'phone')),
  name         TEXT NOT NULL,
  tv_id        TEXT NOT NULL,
  pub_key      TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  -- Scoped credential for a doorbell (n8n, HA): can read the pending count only.
  notify_token_hash TEXT,
  fcm_token    TEXT,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_devices_tv ON devices (tv_id, kind);

-- Metadata only. Ciphertext lives in R2 under {tv_id}/{message_id}/{frame}.
CREATE TABLE IF NOT EXISTS messages (
  id             TEXT PRIMARY KEY,
  tv_id          TEXT NOT NULL,
  from_device_id TEXT NOT NULL,
  urgency        TEXT NOT NULL DEFAULT 'normal' CHECK (urgency IN ('normal', 'interrupt')),
  frames         INTEGER NOT NULL,
  byte_size      INTEGER NOT NULL,
  plain_sha256   TEXT NOT NULL,
  stage          TEXT NOT NULL DEFAULT 'stored'
                 CHECK (stage IN ('stored', 'fetched', 'displayed', 'played')),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL,
  -- Set by the doorbell so one batch interrupts once, not every poll.
  notified_at    INTEGER
);

CREATE INDEX IF NOT EXISTS idx_messages_inbox ON messages (tv_id, stage, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_outbox ON messages (from_device_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_messages_expiry ON messages (expires_at);

-- Short lived, 2-5 minutes. The room id is the capability.
CREATE TABLE IF NOT EXISTS pairing_rooms (
  room             TEXT PRIMARY KEY,
  tv_id            TEXT NOT NULL,
  phone_id         TEXT,
  phone_name       TEXT,
  phone_pub        TEXT,
  phone_token_hash TEXT,
  status           TEXT NOT NULL DEFAULT 'waiting'
                   CHECK (status IN ('waiting', 'joined', 'confirmed', 'approved', 'cancelled')),
  created_at       INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rooms_expiry ON pairing_rooms (expires_at);

-- Fixed-window counters. One row per (bucket, window), pruned by the daily cron.
CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL
);