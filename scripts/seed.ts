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

// Stable identity for a seed class: (teacher_id, name)
async function ensureClass(
  db: PoolClient,
  teacherId: number,
  name: string,
): Promise<number> {
  const existing = await db.query(
    `SELECT id FROM classes WHERE teacher_id = $1 AND name = $2 ORDER BY id LIMIT 1`,
    [teacherId, name],
  );
  if (existing.rows.length > 0) return existing.rows[0].id;

  const created = await db.query(
    `INSERT INTO classes (name, teacher_id) VALUES ($1, $2) RETURNING id`,
    [name, teacherId],
  );
  return created.rows[0].id;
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

    // 1b. Second teacher and an admin, used to verify cross-teacher isolation
    //     and that admin-authored lessons show up for the teachers they're assigned to.
    const otherTeacherRes = await db.query(`
      INSERT INTO users (auth_provider_id, display_name, username, email, role, account_status)
      VALUES ('demo_teacher_2', 'Omar Other', 'omar_other', 'other.teacher@mfcs.test', 'TEACHER', 'ACTIVE')
      ON CONFLICT (email) DO UPDATE SET role = 'TEACHER', account_status = 'ACTIVE'
      RETURNING id;
    `);
    const otherTeacherId = otherTeacherRes.rows[0].id;

    const adminRes = await db.query(`
      INSERT INTO users (auth_provider_id, display_name, username, email, role, account_status)
      VALUES ('demo_admin_1', 'Ada Admin', 'ada_admin', 'admin@mfcs.test', 'ADMIN', 'ACTIVE')
      ON CONFLICT (email) DO UPDATE SET role = 'ADMIN', account_status = 'ACTIVE'
      RETURNING id;
    `);
    const adminId = adminRes.rows[0].id;
    console.log(`Other teacher id: ${otherTeacherId}, admin id: ${adminId}`);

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

    // Other teacher's class and student: must never be visible to Tina Teacher.
    const otherClassId = await ensureClass(db, otherTeacherId, "Intermediate A");
    const otherStudent = await upsertStudent(
      "demo_student_4",
      "Dana Diaz",
      "dana_diaz",
      "dana@mfcs.test",
      otherClassId,
    );
    console.log(`Other teacher's class ready: ID ${otherClassId}`);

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

    // Admin-authored published lesson assigned to BOTH teachers' classes.
    // Should appear on both dashboards, with counts scoped to each teacher's students.
    const sharedId = await ensureLesson(db, adminId, {
      title: "Greetings and Introductions",
      weekNumber: 5,
      status: "PUBLISHED",
      instructions: "Practice common greetings and introducing yourself",
    });
    // Admin-authored DRAFT assigned to Tina's class: should NOT appear for her.
    const adminDraftId = await ensureLesson(db, adminId, {
      title: "Admin Draft: Numbers",
      weekNumber: 9,
      status: "DRAFT",
      instructions: "Unpublished admin draft",
    });
    // Other teacher's own lesson: should NOT appear for Tina.
    const otherLessonId = await ensureLesson(db, otherTeacherId, {
      title: "Travel Phrases",
      weekNumber: 7,
      status: "PUBLISHED",
      instructions: "Useful phrases for travelling",
    });

    // 5. Class assignments (ON CONFLICT now works because lesson IDs are stable)
    await db.query(
      `INSERT INTO class_lessons (class_id, lesson_id)
       VALUES ($1, $2), ($3, $2), ($1, $4)
       ON CONFLICT DO NOTHING`,
      [class1Id, foodId, class2Id, familyId],
    );

    await db.query(
      `INSERT INTO class_lessons (class_id, lesson_id)
       VALUES ($1, $3), ($2, $3), ($1, $4), ($2, $5)
       ON CONFLICT DO NOTHING`,
      [class1Id, otherClassId, sharedId, adminDraftId, otherLessonId],
    );

    // 6. Completed attempts (guarded, with started_at < completed_at)
    await ensureCompletedAttempt(db, s1.rows[0].id, foodId, { percent: 95, correct: 19, total: 20 }, 1);
    await ensureCompletedAttempt(db, s2.rows[0].id, foodId, { percent: 80, correct: 16, total: 20 }, 2);

    // Dana (other teacher's student) completed the shared lesson and her own lesson.
    // Tina's counts for the shared lesson must exclude Dana.
    await ensureCompletedAttempt(db, otherStudent.rows[0].id, sharedId, { percent: 90, correct: 18, total: 20 }, 3);
    await ensureCompletedAttempt(db, otherStudent.rows[0].id, otherLessonId, { percent: 85, correct: 17, total: 20 }, 1);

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