-- Up Migration

ALTER TABLE lessons ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);

CREATE TABLE browser_lesson_imports (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_lesson_id bigint NOT NULL CHECK (source_lesson_id > 0),
  lesson_id integer REFERENCES lessons(id) ON DELETE SET NULL,
  PRIMARY KEY (user_id, source_lesson_id)
);

CREATE INDEX browser_lesson_imports_lesson_idx ON browser_lesson_imports (lesson_id);

-- Down Migration

DROP TABLE browser_lesson_imports;
ALTER TABLE lessons DROP COLUMN revision;
