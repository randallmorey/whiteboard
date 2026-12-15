-- The groups a path is in, outermost first, as a JSON array of lowercase
-- UUIDs, and '[]' for none.  Groups have no table:  a group is the paths that
-- share its ID, so it can never be left empty, and grouping or ungrouping is
-- an ordinary edit of each of its paths.  The application checks the IDs;
-- the database only that it's an array.
ALTER TABLE paths ADD COLUMN group_ids TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(group_ids) AND json_type(group_ids) = 'array');
