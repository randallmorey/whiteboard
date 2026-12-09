-- STRICT tables, so that SQLite rejects values of the wrong type.  IDs are
-- lowercase UUIDs that the application generates.

CREATE TABLE whiteboards (
  id TEXT NOT NULL PRIMARY KEY
    CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*'),
  slug TEXT NOT NULL UNIQUE
    CHECK (length(slug) BETWEEN 1 AND 100 AND slug NOT GLOB '*[^A-Za-z0-9_-]*')
) STRICT;

CREATE TABLE paths (
  -- Stacking order.  Assigned on insert; never exposed or changed.  An alias
  -- of the rowid, so it only grows, and VACUUM keeps it.
  position INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE
    CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*'),
  whiteboard_id TEXT NOT NULL REFERENCES whiteboards (id) ON DELETE CASCADE,
  stroke_color TEXT NOT NULL CHECK (stroke_color IN (
    'text-foreground', 'text-danger-500', 'text-warning-500',
    'text-success-500', 'text-primary-500')),
  stroke_width INTEGER NOT NULL CHECK (stroke_width IN (2, 4, 8, 16)),
  d TEXT NOT NULL CHECK (length(d) BETWEEN 1 AND 100000)
) STRICT;

CREATE INDEX paths_whiteboard_id_position_idx ON paths (whiteboard_id, position);
