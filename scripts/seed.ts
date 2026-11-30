import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config();

import { Pool, PoolClient } from "pg";

type LessonSeed = {
  title: string;
  weekNumber: number;
  status: "PUBLISHED" | "DRAFT";
  instructions: string;
};

// Stable identity for a seed lesson: (creator_id, title)
async function ensureLesson(
  db: PoolClient,
  creatorId: number,
  lesson: LessonSeed,
): Promise<number> {
  const existing = await db.query(
    `SELECT id FROM lessons WHERE creator_id = $1 AND title = $2 ORDER BY id LIMIT 1`,
    [creatorId, lesson.title],
  );
  if (existing.rows.length > 0) {
    await db.query(
      `UPDATE lessons
         SET week_number = $2, status = $3, student_instructions = $4
       WHERE id = $1`,
      [existing.rows[0].id, lesson.weekNumber, lesson.status, lesson.instructions],
    );
    return existing.rows[0].id;
  }

  const created = await db.query(
    `INSERT INTO lessons (title, week_number, status, student_instructions, creator_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [lesson.title, lesson.weekNumber, lesson.status, lesson.instructions, creatorId],
  );
  return created.rows[0].id;
}

async function ensureCompletedAttempt(
  db: PoolClient,
  studentId: number,
  lessonId: number,
  score: { percent: number; correct: number; total: number },
  daysAgo: number,
) {
  const existing = await db.query(
    `SELECT 1 FROM lesson_attempts
      WHERE student_id = $1 AND lesson_id = $2 AND status = 'COMPLETED'
      LIMIT 1`,
    [studentId, lessonId],
  );
  if (existing.rows.length > 0) return;

  // started_at must precede completed_at to satisfy the table constraint
  await db.query(
    `INSERT INTO lesson_attempts
       (student_id, lesson_id, status, score_percent, questions_correct,
        total_questions, started_at, completed_at)
     VALUES
       ($1, $2, 'COMPLETED', $3, $4, $5,
        now() - make_interval(days => $6) - interval '20 minutes',
        now() - make_interval(days => $6))`,
    [studentId, lessonId, score.percent, score.correct, score.total, daysAgo],
  );
}

async function seed() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL is not configured.");
    process.exit(1);
  }

  const pool = new Pool({ connectionString });
  const db = await pool.connect();
  console.log("Seeding database...");

  try {
    await db.query("BEGIN");

    // 1. Demo teacher
    const teacherRes = await db.query(`
      INSERT INTO users (auth_provider_id, display_name, username, email, role, account_status)
      VALUES ('demo_teacher_1', 'Tina Teacher', 'tina_teacher', 'teacher@mfcs.test', 'TEACHER', 'ACTIVE')
      ON CONFLICT (email) DO UPDATE SET role = 'TEACHER', account_status = 'ACTIVE'
      RETURNING id;
    `);
    const teacherId = teacherRes.rows[0].id;
    console.log(`Teacher ready with id: ${teacherId}`);

    // 2. Classes
    let class1Id: number;
    let class2Id: number;
    const existingClasses = await db.query(
      `SELECT id FROM classes WHERE teacher_id = $1 ORDER BY id`,
      [teacherId],
    );
    if (existingClasses.rows.length >= 2) {
      class1Id = existingClasses.rows[0].id;
      class2Id = existingClasses.rows[1].id;
    } else {
      class1Id = (
        await db.query(
          `INSERT INTO classes (name, teacher_id) VALUES ('Beginner A', $1) RETURNING id`,
          [teacherId],
        )
      ).rows[0].id;
      class2Id = (
        await db.query(
          `INSERT INTO classes (name, teacher_id) VALUES ('Beginner B', $1) RETURNING id`,
          [teacherId],
        )
      ).rows[0].id;
    }
    console.log(`Classes ready: IDs ${class1Id}, ${class2Id}`);

    // 3. Students
    const upsertStudent = (
      authId: string,
      name: string,
      username: string,
      email: string,
      classId: number,
    ) =>
      db.query(
        `INSERT INTO users (auth_provider_id, display_name, username, email, role, account_status, student_class_id)
         VALUES ($1, $2, $3, $4, 'STUDENT', 'ACTIVE', $5)
         ON CONFLICT (email) DO UPDATE SET student_class_id = $5
         RETURNING id`,
        [authId, name, username, email, classId],
      );

    const s1 = await upsertStudent("demo_student_1", "Alice Wang", "alice_wang", "alice@mfcs.test", class1Id);
    const s2 = await upsertStudent("demo_student_2", "Sam Student", "sam_student", "student@mfcs.test", class1Id);
    await upsertStudent("demo_student_3", "Bob Chen", "bob_chen", "bob@mfcs.test", class2Id);

    // 4. Lessons (reused by stable identity)
    const foodId = await ensureLesson(db, teacherId, {
      title: "Food Vocabulary",
      weekNumber: 7,
      status: "PUBLISHED",
      instructions: "Practice food vocabulary and pronunciations",
    });
    const familyId = await ensureLesson(db, teacherId, {
      title: "Family Members",
      weekNumber: 6,
      status: "PUBLISHED",
      instructions: "Review family terms and relations",
    });
    await ensureLesson(db, teacherId, {
      title: "Animals and Pets",
      weekNumber: 8,
      status: "DRAFT",
      instructions: "Upcoming draft lesson for Week 8",
    });

    // 5. Class assignments (ON CONFLICT now works because lesson IDs are stable)
    await db.query(
      `INSERT INTO class_lessons (class_id, lesson_id)
       VALUES ($1, $2), ($3, $2), ($1, $4)
       ON CONFLICT DO NOTHING`,
      [class1Id, foodId, class2Id, familyId],
    );

    // 6. Completed attempts (guarded, with started_at < completed_at)
    await ensureCompletedAttempt(db, s1.rows[0].id, foodId, { percent: 95, correct: 19, total: 20 }, 1);
    await ensureCompletedAttempt(db, s2.rows[0].id, foodId, { percent: 80, correct: 16, total: 20 }, 2);

    await db.query("COMMIT");
    console.log("Database seeded successfully!");
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  } finally {
    db.release();
    await pool.end();
  }
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});