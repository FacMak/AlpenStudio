/**
 * Library DB schema (proposal, v1). Versioned via PRAGMA user_version.
 *
 * Conventions:
 *  - Primary keys: UUIDv7 TEXT (stable across machines, exports, MCP calls).
 *  - Timestamps: INTEGER unix epoch milliseconds UTC (`*_utc_ms`) + explicit tz offset where relevant.
 *  - File references: `rel_path` – POSIX, relative to library root (see relpath.ts). Never absolute.
 *  - Unknown/raw vendor data: kept in `*_json` columns so nothing is lost (Spec §3.1/5).
 *  - Per-machine data (caches, proxies, thumbnails, absolute export dirs, window state) is NOT stored here.
 */
import type { Db } from './db.ts';
import { tx } from './db.ts';

export const SCHEMA_VERSION = 2;

const V1 = /* sql */ `
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE device (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('gopro','insta360','garmin','slopes','phone','other')),
  model      TEXT,                -- e.g. 'HERO13 Black', 'X6', 'fenix 8'
  serial     TEXT,
  label      TEXT,
  meta_json  TEXT NOT NULL DEFAULT '{}'
) STRICT;

CREATE TABLE import_batch (
  id            TEXT PRIMARY KEY,
  started_utc_ms  INTEGER NOT NULL,
  finished_utc_ms INTEGER,
  host          TEXT NOT NULL,
  source_label  TEXT,              -- e.g. volume label of SD card (informational only)
  status        TEXT NOT NULL CHECK (status IN ('running','done','aborted')),
  file_count    INTEGER NOT NULL DEFAULT 0,
  byte_count    INTEGER NOT NULL DEFAULT 0
) STRICT;

-- A logical media item (one clip / one recording / one telemetry file / one graphic).
CREATE TABLE media_asset (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL CHECK (kind IN ('video','audio','image','telemetry','graphic','font','template','map')),
  device_id        TEXT REFERENCES device(id),
  import_batch_id  TEXT REFERENCES import_batch(id),
  status           TEXT NOT NULL CHECK (status IN ('importing','ready','missing')),
  captured_utc_ms  INTEGER,
  tz_offset_min    INTEGER,
  time_source      TEXT,           -- 'gps','camera_clock','file_mtime','manual'
  duration_ms      INTEGER,
  width INTEGER, height INTEGER, fps_num INTEGER, fps_den INTEGER,
  codec            TEXT,
  projection       TEXT,           -- 'flat','equirect_2to1'
  probe_json       TEXT NOT NULL DEFAULT '{}',   -- raw ffprobe/vendor metadata (lossless)
  overrides_json   TEXT NOT NULL DEFAULT '{}',   -- manual corrections, never written into originals
  created_utc_ms   INTEGER NOT NULL,
  updated_utc_ms   INTEGER NOT NULL
) STRICT;
CREATE INDEX media_asset_time ON media_asset(captured_utc_ms);
CREATE INDEX media_asset_batch ON media_asset(import_batch_id);

-- Physical files belonging to an asset (original, LRV, THM, sidecars). Read-only after import.
CREATE TABLE media_file (
  id             TEXT PRIMARY KEY,
  asset_id       TEXT NOT NULL REFERENCES media_asset(id) ON DELETE CASCADE,
  role           TEXT NOT NULL CHECK (role IN ('original','low_res','thumbnail','sidecar')),
  rel_path       TEXT NOT NULL UNIQUE,
  size_bytes     INTEGER,
  sha256         TEXT,
  blake3         TEXT,
  mtime_ms       INTEGER,
  source_name    TEXT NOT NULL,     -- original file name on the card
  verified_utc_ms INTEGER
) STRICT;
CREATE INDEX media_file_asset ON media_file(asset_id);
CREATE INDEX media_file_sha ON media_file(sha256);

CREATE TABLE telemetry_source (
  id             TEXT PRIMARY KEY,
  asset_id       TEXT NOT NULL REFERENCES media_asset(id),  -- .fit/.slopes/.gpx file or the MP4 carrying GPMF
  format         TEXT NOT NULL CHECK (format IN ('gpmf','fit','gpx','kml','kmz','geojson','slopes','other')),
  device_id      TEXT REFERENCES device(id),
  start_utc_ms   INTEGER, end_utc_ms INTEGER,
  parser_version TEXT NOT NULL,
  raw_fields_json TEXT NOT NULL DEFAULT '{}',  -- unknown / developer fields preserved
  status         TEXT NOT NULL DEFAULT 'parsed'
) STRICT;

-- Normalised streams; bulk samples live in a portable columnar file (rel_path) or BLOB (decided in PoC 3).
CREATE TABLE telemetry_stream (
  id           TEXT PRIMARY KEY,
  source_id    TEXT NOT NULL REFERENCES telemetry_source(id) ON DELETE CASCADE,
  channel      TEXT NOT NULL,     -- 'gps','speed','altitude','hr','accel','gyro',...
  unit         TEXT,
  sample_count INTEGER NOT NULL,
  rate_hz      REAL,
  quality      TEXT NOT NULL DEFAULT 'measured' CHECK (quality IN ('measured','interpolated','estimated','fallback')),
  data_rel_path TEXT,
  data_blob    BLOB,
  stats_json   TEXT NOT NULL DEFAULT '{}'
) STRICT;

CREATE TABLE skiday (
  id         TEXT PRIMARY KEY,
  local_date TEXT NOT NULL,        -- 'YYYY-MM-DD'
  tz         TEXT NOT NULL,        -- IANA, e.g. 'Europe/Vienna'
  title      TEXT NOT NULL,
  resort_id  TEXT,
  notes      TEXT,
  created_utc_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE project (
  id            TEXT PRIMARY KEY,
  skiday_id     TEXT REFERENCES skiday(id),
  name          TEXT NOT NULL,
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_utc_ms INTEGER NOT NULL,
  updated_utc_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE project_media (
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  asset_id   TEXT NOT NULL REFERENCES media_asset(id),
  PRIMARY KEY (project_id, asset_id)
) STRICT;

-- Source priority per project/channel ("GoPro verwenden", fallback Garmin/Slopes).
CREATE TABLE project_telemetry (
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  source_id  TEXT NOT NULL REFERENCES telemetry_source(id),
  channel    TEXT NOT NULL DEFAULT '*',
  priority   INTEGER NOT NULL,
  PRIMARY KEY (project_id, source_id, channel)
) STRICT;

-- Clip <-> reference-clock sync incl. linear drift.
CREATE TABLE sync_offset (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  asset_id    TEXT NOT NULL REFERENCES media_asset(id),
  offset_ms   REAL NOT NULL,
  drift_ppm   REAL NOT NULL DEFAULT 0,
  method      TEXT NOT NULL CHECK (method IN ('manual','gps','audio','timecode')),
  anchors_json TEXT NOT NULL DEFAULT '[]',
  updated_utc_ms INTEGER NOT NULL,
  UNIQUE (project_id, asset_id)
) STRICT;

CREATE TABLE run (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  seq          INTEGER NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('run','lift','pause')),
  start_utc_ms INTEGER NOT NULL,
  end_utc_ms   INTEGER NOT NULL,
  name         TEXT,
  piste_ref    TEXT,
  origin       TEXT NOT NULL CHECK (origin IN ('auto','manual','slopes')),
  stats_json   TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE INDEX run_project ON run(project_id, start_utc_ms);

CREATE TABLE sequence (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  width INTEGER, height INTEGER, fps_num INTEGER, fps_den INTEGER,  -- NULL = from first clip
  settings_json TEXT NOT NULL DEFAULT '{}',
  updated_utc_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE sequence_item (
  id           TEXT PRIMARY KEY,
  sequence_id  TEXT NOT NULL REFERENCES sequence(id) ON DELETE CASCADE,
  position     INTEGER NOT NULL,
  asset_id     TEXT NOT NULL REFERENCES media_asset(id),
  in_ms        INTEGER NOT NULL,
  out_ms       INTEGER NOT NULL CHECK (out_ms > in_ms),
  audio        TEXT NOT NULL DEFAULT 'original' CHECK (audio IN ('original','mute')),
  widget_set_id TEXT REFERENCES widget_set(id),
  UNIQUE (sequence_id, position)
) STRICT;

CREATE TABLE widget (
  id              TEXT PRIMARY KEY,
  project_id      TEXT REFERENCES project(id) ON DELETE CASCADE,  -- NULL = library preset
  name            TEXT NOT NULL,
  type            TEXT NOT NULL,
  schema_version  INTEGER NOT NULL,
  definition_json TEXT NOT NULL,
  script_rel_path TEXT,
  updated_utc_ms  INTEGER NOT NULL
) STRICT;

CREATE TABLE widget_set (
  id         TEXT PRIMARY KEY,
  project_id TEXT REFERENCES project(id) ON DELETE CASCADE,
  name       TEXT NOT NULL
) STRICT;

CREATE TABLE widget_set_item (
  set_id      TEXT NOT NULL REFERENCES widget_set(id) ON DELETE CASCADE,
  widget_id   TEXT NOT NULL REFERENCES widget(id),
  z           INTEGER NOT NULL,
  layout_json TEXT NOT NULL,  -- normalised (0..1) anchors so 16:9 <-> 9:16 scale cleanly
  PRIMARY KEY (set_id, widget_id)
) STRICT;

CREATE TABLE map_scene (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  style             TEXT NOT NULL,
  camera_json       TEXT NOT NULL DEFAULT '[]',
  snapshot_rel_path TEXT,          -- frozen tiles/terrain for reproducibility (portable)
  updated_utc_ms    INTEGER NOT NULL
) STRICT;

-- Render queue. Output usually lives OUTSIDE the library -> target is a per-machine setting;
-- only a library-relative path is stored if the user exports into the library.
CREATE TABLE render_job (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  sequence_id   TEXT REFERENCES sequence(id),
  preset_json   TEXT NOT NULL,
  output_rel_path TEXT,
  output_name   TEXT,
  status        TEXT NOT NULL CHECK (status IN ('queued','running','done','failed','cancelled','interrupted')),
  host          TEXT,
  progress      REAL NOT NULL DEFAULT 0,
  error         TEXT,
  created_utc_ms INTEGER NOT NULL,
  started_utc_ms INTEGER,
  finished_utc_ms INTEGER
) STRICT;

-- Audit trail: lock takeovers, recoveries, prepare-for-transfer, MCP write actions.
CREATE TABLE library_event (
  id        TEXT PRIMARY KEY,
  at_utc_ms INTEGER NOT NULL,
  host      TEXT NOT NULL,
  kind      TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}'
) STRICT;
`;

// v2 (app phase 1): portable telemetry index per source, labels, app settings per library.
const V2 = /* sql */ `
ALTER TABLE telemetry_source ADD COLUMN kind TEXT;
ALTER TABLE telemetry_source ADD COLUMN label TEXT;
ALTER TABLE telemetry_source ADD COLUMN data_rel_path TEXT;
ALTER TABLE telemetry_source ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE media_asset ADD COLUMN label TEXT;
ALTER TABLE media_asset ADD COLUMN rating INTEGER;
ALTER TABLE project ADD COLUMN notes TEXT;
CREATE TABLE fallback_override (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  metric      TEXT NOT NULL,
  start_utc_ms INTEGER NOT NULL,
  end_utc_ms  INTEGER NOT NULL,
  source_id   TEXT NOT NULL REFERENCES telemetry_source(id),
  created_utc_ms INTEGER NOT NULL
) STRICT;
CREATE TABLE notification (
  id          TEXT PRIMARY KEY,
  project_id  TEXT REFERENCES project(id) ON DELETE CASCADE,
  level       TEXT NOT NULL,
  kind        TEXT NOT NULL,
  message     TEXT NOT NULL,
  data_json   TEXT NOT NULL DEFAULT '{}',
  acknowledged INTEGER NOT NULL DEFAULT 0,
  created_utc_ms INTEGER NOT NULL
) STRICT;
`;

const MIGRATIONS: Record<number, string> = { 1: V1, 2: V2 };

export function getSchemaVersion(db: Db): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

/** Apply pending migrations; refuses to open a library created by a newer app version. */
export function migrate(db: Db): number {
  const cur = getSchemaVersion(db);
  if (cur > SCHEMA_VERSION) {
    throw new Error(`library schema v${cur} is newer than this app (v${SCHEMA_VERSION}) – open read-only or update the app`);
  }
  for (let v = cur + 1; v <= SCHEMA_VERSION; v++) {
    tx(db, () => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version=${v}`);
    });
  }
  return SCHEMA_VERSION;
}
