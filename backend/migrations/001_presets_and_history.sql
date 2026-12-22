CREATE TABLE presets (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 80 AND name = trim(name)),
    target_peak_dbfs REAL NOT NULL CHECK (target_peak_dbfs BETWEEN -12.0 AND -0.5),
    trim_edges INTEGER NOT NULL CHECK (trim_edges IN (0, 1))
) STRICT;

CREATE TABLE analyses (
    id TEXT PRIMARY KEY NOT NULL CHECK (
        length(id) BETWEEN 1 AND 64 AND id NOT GLOB '*[^A-Za-z0-9_-]*'
    ),
    created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0),
    duration_seconds REAL NOT NULL CHECK (duration_seconds > 0 AND duration_seconds <= 600),
    sample_peak_dbfs REAL CHECK (sample_peak_dbfs BETWEEN -90.31 AND 0.0),
    near_full_scale_samples INTEGER NOT NULL CHECK (near_full_scale_samples BETWEEN 0 AND 57600000)
) STRICT;

CREATE INDEX analyses_latest ON analyses (created_at_ms DESC, id DESC);
