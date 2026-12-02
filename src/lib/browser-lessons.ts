"use client";

import { isLesson } from "./lesson-schema";
import { hydrate, type MockDatabase } from "./mock-database";

const importedKey = "mfcs.imported-lessons";

export function browserLessons(importedIds: ReadonlySet<number>) {
  const raw = localStorage.getItem("mfcs.database.v2");
  if (!raw) return [];

  const db = JSON.parse(raw) as MockDatabase;
  if (db.version !== 2) return [];

  // Preserve markers from the first deployed importer. New imports are tracked by PostgreSQL.
  const imported = new Set<number>(
    JSON.parse(localStorage.getItem(importedKey) ?? "[]"),
  );
  return db.lessons
    .filter(({ id }) => !importedIds.has(id) && !imported.has(id))
    .map((row) => hydrate(db, row))
    .filter(isLesson)
    .map((lesson) => ({ ...lesson, status: "DRAFT" as const, classIds: [] }));
}
