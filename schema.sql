-- Run once in Neon Console -> SQL Editor
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT 'Saturday Pickup Soccer',
  session_date DATE NOT NULL,
  kickoff_time TIME NOT NULL DEFAULT '08:00:00',
  grace_minutes INTEGER NOT NULL DEFAULT 5 CHECK (grace_minutes >= 0 AND grace_minutes <= 120),
  timezone TEXT NOT NULL DEFAULT 'America/New_York',
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'LOCKED', 'ENDED')),
  qr_secret TEXT NOT NULL,
  rotate_seconds INTEGER NOT NULL DEFAULT 30 CHECK (rotate_seconds IN (0, 15, 30, 60)),
  token_version INTEGER NOT NULL DEFAULT 1,
  short_code TEXT NOT NULL,
  short_code_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  cap_bens INTEGER CHECK (cap_bens IS NULL OR (cap_bens >= 1 AND cap_bens <= 200)),
  cap_middle INTEGER CHECK (cap_middle IS NULL OR (cap_middle >= 1 AND cap_middle <= 200)),
  cap_tennis INTEGER CHECK (cap_tennis IS NULL OR (cap_tennis >= 1 AND cap_tennis <= 200)),
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS expected_roster (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  sportual_name TEXT NOT NULL,
  name_norm TEXT NOT NULL,
  roster_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (roster_status IN ('PENDING', 'VERIFIED', 'NO_SHOW', 'EXCUSED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (session_id, name_norm)
);

CREATE TABLE IF NOT EXISTS checkins (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  name_norm TEXT NOT NULL,
  expected_id BIGINT REFERENCES expected_roster(id) ON DELETE SET NULL,
  field_choice TEXT CHECK (field_choice IS NULL OR field_choice IN ('BENS', 'MIDDLE', 'TENNIS')),
  field_selected_at TIMESTAMPTZ,
  is_late BOOLEAN NOT NULL DEFAULT FALSE,
  minutes_late INTEGER NOT NULL DEFAULT 0 CHECK (minutes_late >= 0),
  source TEXT NOT NULL DEFAULT 'QR' CHECK (source IN ('QR', 'CODE', 'ADMIN')),
  device_hash TEXT,
  removed BOOLEAN NOT NULL DEFAULT FALSE,
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  note TEXT NOT NULL DEFAULT ''
);

-- One active check-in per player name per week
CREATE UNIQUE INDEX IF NOT EXISTS idx_checkins_unique_name
  ON checkins (session_id, name_norm)
  WHERE removed = FALSE;

-- One browser/phone can only check in one player per week (NULL allowed for admin overrides)
CREATE UNIQUE INDEX IF NOT EXISTS idx_checkins_unique_device
  ON checkins (session_id, device_hash)
  WHERE removed = FALSE AND device_hash IS NOT NULL;

-- One active check-in per expected Sportual sign-up
CREATE UNIQUE INDEX IF NOT EXISTS idx_checkins_unique_expected
  ON checkins (session_id, expected_id)
  WHERE removed = FALSE AND expected_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_checkins_session_time
  ON checkins (session_id, removed, checked_in_at, id);

CREATE INDEX IF NOT EXISTS idx_checkins_device_recent
  ON checkins (device_hash, checked_in_at DESC)
  WHERE removed = FALSE AND device_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_expected_roster_session
  ON expected_roster (session_id, roster_status, sportual_name);
