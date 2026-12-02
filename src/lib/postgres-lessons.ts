import "server-only";
import type { PoolClient } from "pg";
import { getDb } from "./db";
import type { SchoolClass } from "./classes";
import { validateLesson, type Lesson } from "./lessons";
import type { Account } from "./session";

export class LessonError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const lessonContent = `
  SELECT l.*,
    ARRAY(SELECT class_id FROM class_lessons WHERE lesson_id = l.id ORDER BY class_id) AS "classIds",
    ARRAY(
      SELECT to_jsonb(v) - 'editor_key' ||
        jsonb_build_object('id', COALESCE(v.editor_key, v.id), 'order_num', v.order_num - 1,
          'expressions', ARRAY(
            SELECT to_jsonb(e) || jsonb_build_object('concept_id', COALESCE(v.editor_key, v.id),
              'pronunciations', ARRAY(SELECT to_jsonb(p) FROM pronunciations p
                                      WHERE p.expression_id = e.id ORDER BY p.id))
            FROM chinese_expressions e WHERE e.concept_id = v.id ORDER BY e.id
          ),
          'examples', ARRAY(
            SELECT to_jsonb(s) || jsonb_build_object('concept_id', COALESCE(v.editor_key, v.id))
            FROM example_sentences s WHERE s.concept_id = v.id ORDER BY s.id
          ))
      FROM vocabulary_concepts v WHERE v.lesson_id = l.id ORDER BY v.order_num
    ) AS vocabulary,
    ARRAY(
      SELECT to_jsonb(q) - 'editor_key' ||
        jsonb_build_object('id', COALESCE(q.editor_key, q.id), 'order_num', q.order_num - 1,
          'concept_id', COALESCE(v.editor_key, v.id))
      FROM questions q LEFT JOIN vocabulary_concepts v ON v.id = q.concept_id
      WHERE q.lesson_id = l.id ORDER BY q.order_num
    ) AS questions
  FROM lessons l
`;

export async function listLessons(account: Account) {
  const { rows } = await getDb().query<Lesson>(
    `${lessonContent}
    WHERE $1 = 'ADMIN'
      OR ($1 = 'TEACHER' AND l.creator_id = $2)
      OR ($1 = 'STUDENT' AND l.status = 'PUBLISHED'
        AND EXISTS (SELECT 1 FROM class_lessons WHERE lesson_id = l.id AND class_id = $3))
    ORDER BY l.created_at DESC, l.id DESC`,
    [account.role, account.id, account.student_class_id],
  );
  if (account.role === "STUDENT") {
    return {
      lessons: rows.map((lesson) => ({
        ...lesson,
        classIds: [],
        questions: lesson.questions.map((question) => ({
          ...question,
          correct_answer: "",
        })),
      })),
      classes: [],
      importedBrowserLessonIds: [],
    };
  }
  const [classes, imports] = await Promise.all([
    availableClasses(
      getDb(),
      account,
      rows.flatMap((lesson) => lesson.classIds),
    ),
    getDb().query<{ source_lesson_id: string }>(
      "SELECT source_lesson_id FROM browser_lesson_imports WHERE user_id = $1",
      [account.id],
    ),
  ]);
  return {
    lessons: rows,
    classes,
    importedBrowserLessonIds: imports.rows.map(({ source_lesson_id }) =>
      Number(source_lesson_id),
    ),
  };
}

async function availableClasses(
  db: Pick<PoolClient, "query">,
  account: Account,
  existingClassIds: number[] = [],
) {
  const { rows } = await db.query<SchoolClass>(
    `SELECT id, name, teacher_id FROM classes
     WHERE $1 = 'ADMIN' OR teacher_id = $2 OR id = ANY($3::integer[])
     ORDER BY name, id`,
    [account.role, account.id, existingClassIds],
  );
  return rows;
}

async function transaction<T>(action: (db: PoolClient) => Promise<T>) {
  const db = await getDb().connect();
  try {
    await db.query("BEGIN");
    const result = await action(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    if (typeof error === "object" && error !== null && "code" in error) {
      if (error.code === "23503") {
        throw new LessonError(
          409,
          "This change conflicts with existing lesson records or student progress.",
        );
      }
      if (
        error.code === "23505" ||
        error.code === "22003" ||
        error.code === "22021"
      ) {
        throw new LessonError(
          422,
          "Lesson content contains duplicate or invalid values.",
        );
      }
    }
    throw error;
  } finally {
    db.release();
  }
}

function checkStaff(account: Account) {
  if (account.role === "STUDENT")
    throw new LessonError(403, "You may only view assigned lessons.");
}

async function lockLesson(db: PoolClient, account: Account, id: number) {
  const { rows } = await db.query<
    Pick<Lesson, "creator_id" | "status" | "revision">
  >(
    "SELECT creator_id, status, revision FROM lessons WHERE id = $1 FOR UPDATE",
    [id],
  );
  const lesson = rows[0];
  if (
    !lesson ||
    (account.role === "TEACHER" && lesson.creator_id !== account.id)
  ) {
    throw new LessonError(404, "Lesson could not be found.");
  }
  return lesson;
}

async function readLesson(db: PoolClient, id: number) {
  const { rows } = await db.query<Lesson>(`${lessonContent} WHERE l.id = $1`, [
    id,
  ]);
  return rows[0];
}

async function writeContent(db: PoolClient, id: number, lesson: Lesson) {
  await db.query("DELETE FROM class_lessons WHERE lesson_id = $1", [id]);
  await db.query(
    "INSERT INTO class_lessons (lesson_id, class_id) SELECT $1, unnest($2::integer[])",
    [id, lesson.classIds],
  );

  // Shift the old positions above both lists before upserting their final order.
  for (const [table, count] of [
    ["vocabulary_concepts", lesson.vocabulary.length],
    ["questions", lesson.questions.length],
  ] as const) {
    await db.query(
      `UPDATE ${table}
       SET editor_key = COALESCE(editor_key, id), order_num = order_num + (
         SELECT COALESCE(max(order_num), 0) FROM ${table} WHERE lesson_id = $1
       ) + $2
       WHERE lesson_id = $1`,
      [id, count],
    );
  }

  await db.query(
    `DELETE FROM pronunciations USING chinese_expressions e, vocabulary_concepts v
     WHERE pronunciations.expression_id = e.id AND e.concept_id = v.id AND v.lesson_id = $1`,
    [id],
  );
  await db.query(
    `DELETE FROM chinese_expressions USING vocabulary_concepts v
     WHERE concept_id = v.id AND v.lesson_id = $1`,
    [id],
  );
  await db.query(
    `DELETE FROM example_sentences USING vocabulary_concepts v
     WHERE concept_id = v.id AND v.lesson_id = $1`,
    [id],
  );

  const concepts = new Map<number, number>();
  for (const [index, concept] of lesson.vocabulary.entries()) {
    const {
      rows: [row],
    } = await db.query<{ id: number }>(
      `INSERT INTO vocabulary_concepts (lesson_id, editor_key, order_num, primary_meaning, context_notes)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (lesson_id, editor_key) DO UPDATE SET order_num = EXCLUDED.order_num,
         primary_meaning = EXCLUDED.primary_meaning, context_notes = EXCLUDED.context_notes
       RETURNING id`,
      [
        id,
        concept.id,
        index + 1,
        concept.primary_meaning,
        concept.context_notes,
      ],
    );
    concepts.set(concept.id, row.id);
    for (const expression of concept.expressions) {
      const {
        rows: [stored],
      } = await db.query<{ id: number }>(
        `INSERT INTO chinese_expressions (concept_id, traditional_chinese, simplified_chinese)
         VALUES ($1, $2, $3) RETURNING id`,
        [row.id, expression.traditional_chinese, expression.simplified_chinese],
      );
      for (const reading of expression.pronunciations) {
        await db.query(
          `INSERT INTO pronunciations (expression_id, language, romanization_system, reading, audio_s3_key)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            stored.id,
            reading.language,
            reading.romanization_system,
            reading.reading,
            reading.audio_s3_key,
          ],
        );
      }
    }
    for (const example of concept.examples) {
      await db.query(
        `INSERT INTO example_sentences (concept_id, traditional_chinese, simplified_chinese, english_translation)
         VALUES ($1, $2, $3, $4)`,
        [
          row.id,
          example.traditional_chinese,
          example.simplified_chinese,
          example.english_translation,
        ],
      );
    }
  }

  for (const [index, question] of lesson.questions.entries()) {
    await db.query(
      `INSERT INTO questions (lesson_id, editor_key, concept_id, question_type, order_num, prompt, correct_answer, options)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (lesson_id, editor_key) DO UPDATE SET concept_id = EXCLUDED.concept_id,
         question_type = EXCLUDED.question_type, order_num = EXCLUDED.order_num, prompt = EXCLUDED.prompt,
         correct_answer = EXCLUDED.correct_answer, options = EXCLUDED.options`,
      [
        id,
        question.id,
        question.concept_id === null ? null : concepts.get(question.concept_id),
        question.question_type,
        index + 1,
        question.prompt,
        question.correct_answer,
        question.options === null ? null : JSON.stringify(question.options),
      ],
    );
  }
  await db.query(
    "DELETE FROM questions WHERE lesson_id = $1 AND order_num > $2",
    [id, lesson.questions.length],
  );
  await db.query(
    "DELETE FROM vocabulary_concepts WHERE lesson_id = $1 AND order_num > $2",
    [id, lesson.vocabulary.length],
  );
}

async function persist(db: PoolClient, lesson: Lesson, id?: number) {
  const values = [
    lesson.title,
    lesson.week_number,
    lesson.status,
    lesson.student_instructions,
  ];
  if (id === undefined) {
    const {
      rows: [row],
    } = await db.query<{ id: number }>(
      `INSERT INTO lessons (title, week_number, status, student_instructions, creator_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [...values, lesson.creator_id],
    );
    id = row.id;
  } else {
    await db.query(
      "UPDATE lessons SET title = $1, week_number = $2, status = $3, student_instructions = $4, revision = revision + 1 WHERE id = $5",
      [...values, id],
    );
  }
  await writeContent(db, id, lesson);
  return readLesson(db, id);
}

async function validateAndPersist(
  db: PoolClient,
  account: Account,
  input: Lesson,
  id?: number,
) {
  const previous = id === undefined ? null : await lockLesson(db, account, id);
  if (previous && input.revision !== previous.revision) {
    throw new LessonError(
      409,
      "This lesson changed since you opened it. Copy your unsaved edits before reloading.",
    );
  }
  const existingClasses =
    id === undefined
      ? []
      : (
          await db.query<{ class_id: number }>(
            "SELECT class_id FROM class_lessons WHERE lesson_id = $1",
            [id],
          )
        ).rows.map(({ class_id }) => class_id);
  const status = previous?.status === "PUBLISHED" ? "PUBLISHED" : input.status;
  const lesson: Lesson = {
    ...input,
    status,
    creator_id: previous?.creator_id ?? account.id,
  };
  const issues = validateLesson(
    lesson,
    status === "PUBLISHED",
    account,
    await availableClasses(db, account, existingClasses),
  );
  if (
    new Set(lesson.vocabulary.map(({ id }) => id)).size !==
      lesson.vocabulary.length ||
    new Set(lesson.questions.map(({ id }) => id)).size !==
      lesson.questions.length
  ) {
    issues.push(
      "Vocabulary and question IDs must be unique within the lesson.",
    );
  }
  if (issues.length) throw new LessonError(422, issues.join(" "));
  return persist(db, lesson, id);
}

export function saveLesson(account: Account, input: Lesson, id?: number) {
  checkStaff(account);
  return transaction((db) => validateAndPersist(db, account, input, id));
}

export function importBrowserLesson(account: Account, input: Lesson) {
  checkStaff(account);
  return transaction(async (db) => {
    const key = [account.id, input.id];
    const claim = await db.query(
      `INSERT INTO browser_lesson_imports (user_id, source_lesson_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      key,
    );
    if (!claim.rowCount) {
      const result = await db.query<{ lesson_id: number | null }>(
        `SELECT lesson_id FROM browser_lesson_imports
         WHERE user_id = $1 AND source_lesson_id = $2`,
        key,
      );
      const id = result.rows[0]?.lesson_id;
      if (id == null)
        throw new LessonError(
          409,
          "This browser lesson was already imported and its draft was deleted.",
        );
      const lesson = await readLesson(db, id);
      if (!lesson)
        throw new LessonError(
          409,
          "This browser lesson was already imported and its draft was deleted.",
        );
      return lesson;
    }
    const lesson = await validateAndPersist(db, account, {
      ...input,
      status: "DRAFT",
      classIds: [],
    });
    await db.query(
      `UPDATE browser_lesson_imports SET lesson_id = $3
       WHERE user_id = $1 AND source_lesson_id = $2`,
      [...key, lesson.id],
    );
    return lesson;
  });
}

export function duplicateLesson(account: Account, id: number) {
  checkStaff(account);
  return transaction(async (db) => {
    await lockLesson(db, account, id);
    const source = await readLesson(db, id);
    return persist(db, {
      ...source,
      title: `${source.title || "Untitled lesson"} (copy)`,
      creator_id: account.id,
      status: "DRAFT",
      classIds: [],
    });
  });
}

export function deleteLesson(account: Account, id: number) {
  checkStaff(account);
  return transaction(async (db) => {
    await lockLesson(db, account, id);
    const source = await readLesson(db, id);
    await writeContent(db, id, {
      ...source,
      classIds: [],
      vocabulary: [],
      questions: [],
    });
    await db.query("DELETE FROM lessons WHERE id = $1", [id]);
  });
}
