CREATE TABLE whiteboards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[A-Za-z0-9_-]{1,100}$')
);

CREATE TABLE paths (
  id uuid PRIMARY KEY,
  whiteboard_id uuid NOT NULL REFERENCES whiteboards (id) ON DELETE CASCADE,
  -- Stacking order.  Assigned on insert; never exposed or changed.
  position bigint GENERATED ALWAYS AS IDENTITY,
  stroke_color text NOT NULL CHECK (stroke_color IN (
    'text-foreground', 'text-danger-500', 'text-warning-500',
    'text-success-500', 'text-primary-500')),
  stroke_width smallint NOT NULL CHECK (stroke_width IN (2, 4, 8, 16)),
  d text NOT NULL CHECK (char_length(d) BETWEEN 1 AND 100000)
);

CREATE INDEX paths_whiteboard_id_position_idx ON paths (whiteboard_id, position);
