-- Up Migration

-- Keep browser-generated content keys separate from database foreign keys.
ALTER TABLE vocabulary_concepts ADD COLUMN editor_key bigint,
  ADD UNIQUE (lesson_id, editor_key);
ALTER TABLE questions ADD COLUMN editor_key bigint,
  ADD UNIQUE (lesson_id, editor_key);

-- Down Migration

ALTER TABLE questions DROP COLUMN editor_key;
ALTER TABLE vocabulary_concepts DROP COLUMN editor_key;
