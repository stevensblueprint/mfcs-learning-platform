import { test, mock, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import pg from "pg";
// ============================================================================
// SETUP: fixtures, fake DBs, module mock, then dynamic imports.
// Order matters: mock.module("@/lib/db") must run before anything that
// imports it is loaded.
// ============================================================================

// ============================================================================
// NEW: shared fixture + scoped fake DB
// Unlike the mocks above, this one actually filters by the teacher id the code
// passes in, so a query that forgets to pass it (or passes the wrong one)
// produces wrong data and the test fails.
// ============================================================================

const fixtures = {
  users: {
    1: { id: 1, display_name: "Tina Teacher", email: "teacher@mfcs.test", role: "TEACHER", account_status: "ACTIVE" },
    2: { id: 2, display_name: "Tom Teacher", email: "tom@mfcs.test", role: "TEACHER", account_status: "ACTIVE" },
  },
  classes: [
    { id: 10, teacher_id: 1, name: "Beginner A", student_count: 12 },
    { id: 20, teacher_id: 2, name: "Beginner B", student_count: 8 },
  ],
  students: [
    { id: 501, teacher_id: 1, display_name: "Alice Wang", email: "alice@mfcs.test", class_id: 10, class_name: "Beginner A" },
    { id: 601, teacher_id: 2, display_name: "Bob Lee", email: "bob@mfcs.test", class_id: 20, class_name: "Beginner B" },
  ],
};

function makeScopedDb(log = []) {
  return {
    async query(sql, params) {
      log.push({ sql, params });
      const teacherId = params?.[0];

      if (sql.includes("WHERE id = $1 AND account_status = 'ACTIVE'")) {
        const u = fixtures.users[teacherId];
        return { rows: u ? [u] : [] };
      }
      if (sql.includes("FROM classes c")) {
        return { rows: fixtures.classes.filter((c) => c.teacher_id === teacherId) };
      }
      if (sql.includes("teacher_students AS")) {
        return { rows: fixtures.students.filter((s) => s.teacher_id === teacherId) };
      }
      if (sql.includes("FROM users u")) {
        // Analytics ownership check. getStudentAnalytics passes
        // params = [studentId, teacherId].
        const [studentId, ownerId] = params;
        const s = fixtures.students.find(
          (s) => s.id === studentId && s.teacher_id === ownerId,
        );
        return { rows: s ? [s] : [], rowCount: s ? 1 : 0 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

const sessionUsers = new Map([
  [
    1,
    {
      id: 1,
      display_name: "Tina Teacher",
      email: "teacher@mfcs.test",
      role: "TEACHER",
      account_status: "ACTIVE",
    },
  ],
  [
    // NEW: second teacher so we can test cross-teacher access at the route level
    2,
    {
      id: 2,
      display_name: "Tom Teacher",
      email: "tom@mfcs.test",
      role: "TEACHER",
      account_status: "ACTIVE",
    },
  ],
  [
    99,
    {
      id: 99,
      display_name: "Sneaky Student",
      email: "student@mfcs.test",
      role: "STUDENT",
      account_status: "ACTIVE",
    },
  ],
]);

// NEW: non-session queries fall through to the scoped fake DB (previously they
// returned empty rows, which would make a cross-teacher route test pass vacuously).
const routeScopedDb = makeScopedDb();

const routeDb = {
  calls: 0,
  async query(sql, params) {
    routeDb.calls += 1;
    if (sql.includes("WHERE id = $1 AND account_status = 'ACTIVE'")) {
      const row = sessionUsers.get(params[0]);
      return { rows: row ? [row] : [] };
    }
    return routeScopedDb.query(sql, params);
  },
};

mock.module("@/lib/db", {
  exports: { getDb: () => routeDb },
});

// teacher-dashboard.ts must also be imported AFTER the mock is registered.
// Static imports are hoisted, which would load it with the real getDb() and the
// routes (which call getStudentAnalytics / getTeacherDashboardData without a
// db argument) would hit the real database.
const { getTeacherDashboardData, getStudentAnalytics, AuthorizationError } =
  await import("../src/lib/server/teacher-dashboard.ts");

// Import routes only after the mock is registered so that auth.ts picks up
// the stubbed getDb().
const { GET: getTeacherDashboardRoute } = await import(
  "../src/app/api/teacher/dashboard/route.ts"
);
const { GET: getStudentAnalyticsRoute } = await import(
  "../src/app/api/teacher/students/[id]/route.ts"
);

// ============================================================================
// ORIGINAL TESTS (unchanged)
// ============================================================================

test("teacher dashboard rejects unauthorized user roles", async () => {
  const mockDb = {
    async query(sql) {
      if (sql.includes("WHERE id = $1 AND account_status = 'ACTIVE'")) {
        return {
          rows: [
            {
              id: 99,
              display_name: "Sneaky Student",
              email: "student@mfcs.test",
              role: "STUDENT",
              account_status: "ACTIVE",
            },
          ],
        };
      }
      return { rows: [] };
    },
  };

  await assert.rejects(
    getTeacherDashboardData(99, mockDb),
    /User is not authorized as a teacher/,
  );
});

test("teacher dashboard loads scoped classes, lessons, and students with metrics", async () => {
  const teacherId = 1;

  const mockDb = {
    async query(sql, params) {
      // 1. User check
      if (sql.includes("WHERE id = $1 AND account_status = 'ACTIVE'")) {
        assert.equal(params[0], teacherId);
        return {
          rows: [
            {
              id: teacherId,
              display_name: "Tina Teacher",
              email: "teacher@mfcs.test",
              role: "TEACHER",
              account_status: "ACTIVE",
            },
          ],
        };
      }

      // 2. Classes query
      if (sql.includes("FROM classes c")) {
        assert.equal(params[0], teacherId);
        return {
          rows: [
            { id: 10, name: "Beginner A", student_count: 12 },
            { id: 20, name: "Beginner B", student_count: 8 },
          ],
        };
      }

      // 3. Recent lesson overview query
      if (sql.includes("latest_lesson AS")) {
        assert.equal(params[0], teacherId);
        return {
          rows: [
            {
              lesson_id: 101,
              week_number: 7,
              title: "Food Vocabulary",
              assigned_student_count: 18,
              completed_count: 13,
              not_completed_count: 5,
            },
          ],
        };
      }

      // 4. Lessons list query
      if (sql.includes("FROM lessons l")) {
        assert.equal(params[0], teacherId);
        return {
          rows: [
            {
              id: 101,
              title: "Food Vocabulary",
              week_number: 7,
              status: "PUBLISHED",
              assigned_classes: [{ id: 10, name: "Beginner A" }],
              completion_count: 13,
              total_assigned: 18,
              created_at: new Date("2026-10-01T10:00:00Z"),
              updated_at: new Date("2026-10-02T10:00:00Z"),
            },
            {
              id: 100,
              title: "Family Members",
              week_number: 6,
              status: "DRAFT",
              assigned_classes: [],
              completion_count: 0,
              total_assigned: 0,
              created_at: new Date("2026-09-20T10:00:00Z"),
              updated_at: new Date("2026-09-20T10:00:00Z"),
            },
          ],
        };
      }

      // 5. Students list query
      if (sql.includes("teacher_students AS")) {
        assert.equal(params[0], teacherId);
        return {
          rows: [
            {
              id: 501,
              display_name: "Alice Wang",
              email: "alice@mfcs.test",
              class_id: 10,
              class_name: "Beginner A",
              percent_completed: 85,
              latest_lesson_title: "Food Vocabulary",
              latest_completed_at: new Date("2026-10-03T15:30:00Z"),
            },
          ],
        };
      }

      return { rows: [] };
    },
  };

  const data = await getTeacherDashboardData(teacherId, mockDb);

  assert.equal(data.teacher.displayName, "Tina Teacher");
  assert.equal(data.classes.length, 2);
  assert.equal(data.classes[0].name, "Beginner A");
  assert.equal(data.recentLessonOverview?.title, "Food Vocabulary");
  assert.equal(data.recentLessonOverview?.assignedStudentCount, 18);
  assert.equal(data.recentLessonOverview?.completedCount, 13);
  assert.equal(data.recentLessonOverview?.notCompletedCount, 5);

  assert.equal(data.lessons.length, 2);
  assert.equal(data.lessons[0].title, "Food Vocabulary");
  assert.equal(data.lessons[0].completionCount, 13);
  assert.equal(data.lessons[1].status, "DRAFT");

  assert.equal(data.students.length, 1);
  assert.equal(data.students[0].displayName, "Alice Wang");
  assert.equal(data.students[0].percentCompleted, 85);
  assert.equal(data.students[0].latestCompletedLessonTitle, "Food Vocabulary");
});

test("teacher dashboard handles empty data state gracefully", async () => {
  const teacherId = 2;
  const mockDb = {
    async query(sql) {
      if (sql.includes("WHERE id = $1 AND account_status = 'ACTIVE'")) {
        return {
          rows: [
            {
              id: teacherId,
              display_name: "New Teacher",
              email: "new@mfcs.test",
              role: "TEACHER",
              account_status: "ACTIVE",
            },
          ],
        };
      }
      return { rows: [] };
    },
  };

  const data = await getTeacherDashboardData(teacherId, mockDb);
  assert.equal(data.teacher.displayName, "New Teacher");
  assert.deepEqual(data.classes, []);
  assert.equal(data.recentLessonOverview, null);
  assert.deepEqual(data.lessons, []);
  assert.deepEqual(data.students, []);
});

test("student analytics verifies student belongs to teacher's class", async () => {
  const teacherId = 1;
  const unauthorizedStudentId = 999;

  const mockDb = {
    async query() {
      // Verification check returns no rows
      return { rows: [], rowCount: 0 };
    },
  };

  await assert.rejects(
    getStudentAnalytics(teacherId, unauthorizedStudentId, mockDb),
    AuthorizationError,
  );
});

test("student analytics returns lesson progress and attempts for authorized student", async () => {
  const teacherId = 1;
  const studentId = 501;

  const mockDb = {
    async query(sql) {
      if (sql.includes("FROM users u")) {
        return {
          rows: [
            {
              id: studentId,
              display_name: "Alice Wang",
              class_id: 10,
              class_name: "Beginner A",
            },
          ],
          rowCount: 1,
        };
      }

      if (sql.includes("FROM class_lessons cl")) {
        return {
          rows: [
            {
              lesson_id: 101,
              lesson_title: "Food Vocabulary",
              week_number: 7,
              status: "COMPLETED",
              latest_score: 95,
              best_score: 95,
              attempt_count: 2,
              has_completed: true,
            },
            {
              lesson_id: 102,
              lesson_title: "Animals",
              week_number: 8,
              status: "NOT_STARTED",
              latest_score: null,
              best_score: null,
              attempt_count: 0,
              has_completed: false,
            },
          ],
          rowCount: 2,
        };
      }

      return { rows: [] };
    },
  };

  const analytics = await getStudentAnalytics(teacherId, studentId, mockDb);
  assert.equal(analytics.student.displayName, "Alice Wang");
  assert.equal(analytics.student.className, "Beginner A");
  assert.equal(analytics.student.percentCompleted, 50); // 1 of 2 completed
  assert.equal(analytics.lessons.length, 2);
  assert.equal(analytics.lessons[0].status, "COMPLETED");
  assert.equal(analytics.lessons[0].bestScore, 95);
  assert.equal(analytics.lessons[1].status, "NOT_STARTED");
});

// ============================================================================
// NEW: mock-level isolation tests
// ============================================================================

test("teacher only sees their own classes and students", async () => {
  const data = await getTeacherDashboardData(2, makeScopedDb());
  assert.deepEqual(data.classes.map((c) => c.name), ["Beginner B"]);
  assert.deepEqual(data.students.map((s) => s.displayName), ["Bob Lee"]);
  assert.ok(!data.students.some((s) => s.displayName === "Alice Wang"));
});

test("teacher cannot load analytics for another teacher's student", async () => {
  await assert.rejects(
    getStudentAnalytics(2, 501, makeScopedDb()), // Tom asking about Alice
    AuthorizationError,
  );
});

test("teacher can load analytics for their own student (positive control)", async () => {
  // Guards the denial test above from passing only because everything is denied.
  const a = await getStudentAnalytics(1, 501, makeScopedDb()); // Tina -> Alice
  assert.equal(a.student.displayName, "Alice Wang");
});

test("every dashboard query is scoped by the teacher id", async () => {
  const log = [];
  await getTeacherDashboardData(1, makeScopedDb(log));
  assert.ok(log.length > 1, "expected multiple queries to be logged");
  for (const { sql, params } of log) {
    assert.equal(params?.[0], 1, `query not scoped to teacher: ${sql.slice(0, 60)}`);
  }
});

// ============================================================================
// ROUTE TESTS (original, plus new cross-teacher cases)
// Route auth resolves the session through getSessionUser() in
// src/lib/server/auth.ts, which queries the real database and has fallbacks
// (demo teacher, header-trusting catch block) that make results depend on
// DATABASE_URL and DB contents. Stub "@/lib/db" so these tests are
// deterministic. Requires: node --experimental-test-module-mocks
// ============================================================================


test("GET /api/teacher/dashboard returns 403 when called by student", async () => {
  const request = new Request("http://localhost/api/teacher/dashboard", {
    headers: {
      "x-user-id": "99",
      "x-user-role": "STUDENT",
    },
  });

  const response = await getTeacherDashboardRoute(request);
  assert.equal(response.status, 403);
  const data = await response.json();
  assert.match(data.error, /Teacher role required/);
});

test("GET /api/teacher/students/[id] rejects invalid student ID with 400", async () => {
  const request = new Request("http://localhost/api/teacher/students/invalid", {
    headers: {
      "x-user-id": "1",
      "x-user-role": "TEACHER",
    },
  });

  const response = await getStudentAnalyticsRoute(request, {
    params: Promise.resolve({ id: "not-a-number" }),
  });
  assert.equal(response.status, 400);
  const data = await response.json();
  assert.match(data.error, /Invalid student ID parameter/);
});

test("teacher routes reject header-based auth and return 401 in production", async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  routeDb.calls = 0;

  try {
    const headers = {
      "x-user-id": "1",
      "x-user-email": "teacher@mfcs.test",
      "x-user-role": "TEACHER",
    };

    const dashboardRes = await getTeacherDashboardRoute(
      new Request("http://localhost/api/teacher/dashboard", { headers }),
    );
    assert.equal(dashboardRes.status, 401);

    const analyticsRes = await getStudentAnalyticsRoute(
      new Request("http://localhost/api/teacher/students/2", { headers }),
      { params: Promise.resolve({ id: "2" }) },
    );
    assert.equal(analyticsRes.status, 401);

    // Identity must never be derived from headers or the database in production.
    assert.equal(routeDb.calls, 0);
  } finally {
    if (prevNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = prevNodeEnv;
    }
  }
});

// --- NEW route tests --------------------------------------------------------

test("GET /api/teacher/students/[id] denies a teacher requesting another teacher's student", async () => {
  // Tom (id 2) asks for Alice (id 501), who belongs to Tina.
  const request = new Request("http://localhost/api/teacher/students/501", {
    headers: { "x-user-id": "2", "x-user-role": "TEACHER" },
  });

  const response = await getStudentAnalyticsRoute(request, {
    params: Promise.resolve({ id: "501" }),
  });

  // Use whichever your route maps AuthorizationError to; tighten to one value.
  assert.ok(
    [403, 404].includes(response.status),
    `expected 403 or 404, got ${response.status}`,
  );
  const body = await response.text();
  assert.ok(!body.includes("Alice Wang"), "response leaked another teacher's student");
});

test("GET /api/teacher/students/[id] still allows a teacher to read their own student", async () => {
  // Guards against the denial test passing only because everything is denied.
  const request = new Request("http://localhost/api/teacher/students/501", {
    headers: { "x-user-id": "1", "x-user-role": "TEACHER" },
  });

  const response = await getStudentAnalyticsRoute(request, {
    params: Promise.resolve({ id: "501" }),
  });
  assert.equal(response.status, 200);
});

test("GET /api/teacher/dashboard only returns the calling teacher's data", async () => {
  routeDb.calls = 0;
  const request = new Request("http://localhost/api/teacher/dashboard", {
    headers: { "x-user-id": "2", "x-user-role": "TEACHER" },
  });

  const response = await getTeacherDashboardRoute(request);
  assert.equal(response.status, 200);
  // Proves the @/lib/db mock is actually in use (not a real DB or header fallback).
  assert.ok(routeDb.calls > 0, "route did not use the mocked DB");
  const body = await response.text();
  assert.ok(body.includes("Bob Lee"));
  assert.ok(!body.includes("Alice Wang"), "response leaked another teacher's student");
});

// ============================================================================
// NEW: integration tests against a real Postgres, using your seed script.
// These are what actually verify the SQL (JOINs / WHERE clauses).
// Skipped automatically unless TEST_DATABASE_URL is set.
//
// Point TEST_DATABASE_URL at a THROWAWAY database with your schema applied.
// The seed upserts users and inserts attempts, so don't use dev data.
// ============================================================================

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

describe("teacher isolation (real Postgres)", { skip: !TEST_DB_URL }, () => {
  let pool;
  const ids = {};

  const idOf = async (email) =>
    (await pool.query("SELECT id FROM users WHERE email = $1", [email])).rows[0].id;

  before(async () => {
    // Seed is idempotent; run as a child process since it calls process.exit.
    // dotenv doesn't override vars that are already set, so this DATABASE_URL
    // wins over the one in .env.local and the seed can't touch your dev DB.
    execFileSync("npx tsx scripts/seed.ts", {
      stdio: "inherit",
      shell: true, // needed on Windows, where npx is npx.cmd
      env: { ...process.env, DATABASE_URL: TEST_DB_URL },
    });

    pool = new pg.Pool({ connectionString: TEST_DB_URL });
    ids.tina = await idOf("teacher@mfcs.test");
    ids.omar = await idOf("other.teacher@mfcs.test");
    ids.alice = await idOf("alice@mfcs.test");
    ids.dana = await idOf("dana@mfcs.test");
  });

  after(async () => {
    await pool?.end();
  });

  test("Tina sees only her classes and students", async () => {
    const data = await getTeacherDashboardData(ids.tina, pool);
    assert.deepEqual(data.classes.map((c) => c.name).sort(), ["Beginner A", "Beginner B"]);

    const students = data.students.map((s) => s.displayName);
    assert.ok(students.includes("Alice Wang"));
    assert.ok(!students.includes("Dana Diaz"), "Dana leaked to Tina");
  });

  test("Omar sees only his class and student", async () => {
    const data = await getTeacherDashboardData(ids.omar, pool);
    assert.deepEqual(data.classes.map((c) => c.name), ["Intermediate A"]);
    assert.deepEqual(data.students.map((s) => s.displayName), ["Dana Diaz"]);
  });

  test("Tina cannot load analytics for Omar's student, and vice versa", async () => {
    await assert.rejects(getStudentAnalytics(ids.tina, ids.dana, pool), AuthorizationError);
    await assert.rejects(getStudentAnalytics(ids.omar, ids.alice, pool), AuthorizationError);
  });

  test("teachers can load analytics for their own students", async () => {
    const a = await getStudentAnalytics(ids.tina, ids.alice, pool);
    assert.equal(a.student.displayName, "Alice Wang");
    const d = await getStudentAnalytics(ids.omar, ids.dana, pool);
    assert.equal(d.student.displayName, "Dana Diaz");
  });

  test("lesson lists exclude other teachers' lessons and admin drafts", async () => {
    const titles = (await getTeacherDashboardData(ids.tina, pool)).lessons.map((l) => l.title);
    assert.ok(!titles.includes("Travel Phrases"), "Omar's lesson leaked");
    assert.ok(!titles.includes("Admin Draft: Numbers"), "admin draft leaked");
    assert.ok(titles.includes("Greetings and Introductions"));
  });

  test("shared lesson completion counts are scoped per teacher", async () => {
    const find = async (id) =>
      (await getTeacherDashboardData(id, pool)).lessons.find(
        (l) => l.title === "Greetings and Introductions",
      );
    // Only Dana (Omar's student) completed it.
    assert.equal((await find(ids.tina))?.completionCount, 0);
    assert.equal((await find(ids.omar))?.completionCount, 1);
  });

  test("Alice's analytics don't include lessons from Omar's classes", async () => {
    const a = await getStudentAnalytics(ids.tina, ids.alice, pool);
    assert.ok(!a.lessons.some((l) => l.lessonTitle === "Travel Phrases"));
  });
});