import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

import * as schema from "~/db/schema";
import { readPeriod } from "~/lib/analytics-period";
import { getInstructorOverview } from "./analyticsService";
import { createTeamPurchase } from "./purchaseService";

// Saturday 28 Nov 2026, midday UTC.
const NOW = new Date("2026-11-28T12:00:00.000Z");

function insertPurchase(courseId: number, amountPaid: number, createdAt: string) {
  return testDb
    .insert(schema.purchases)
    .values({ userId: base.user.id, courseId, amountPaid, country: "US", createdAt })
    .returning()
    .get();
}

let courseSlug = 0;

function insertCourse(
  instructorId: number,
  status: schema.CourseStatus,
  price = 5000
) {
  courseSlug += 1;
  return testDb
    .insert(schema.courses)
    .values({
      title: `Course ${courseSlug}`,
      slug: `course-${courseSlug}`,
      description: "A course",
      salesCopy: "Sales copy",
      instructorId,
      categoryId: base.category.id,
      status,
      price,
    })
    .returning()
    .get();
}

function insertInstructor(email: string) {
  return testDb
    .insert(schema.users)
    .values({ name: email, email, role: schema.UserRole.Instructor })
    .returning()
    .get();
}

function insertStudent(email: string) {
  return testDb
    .insert(schema.users)
    .values({ name: email, email, role: schema.UserRole.Student })
    .returning()
    .get();
}

function insertEnrollment(
  userId: number,
  courseId: number,
  enrolledAt: string,
  completedAt: string | null = null
) {
  return testDb
    .insert(schema.enrollments)
    .values({ userId, courseId, enrolledAt, completedAt })
    .returning()
    .get();
}

let enrollee = 0;

/** Enrolls a fresh student, so one course can hold many enrollments. */
function enroll(courseId: number, enrolledAt: string, completedAt: string | null = null) {
  enrollee += 1;
  const student = insertStudent(`enrollee-${enrollee}@example.com`);
  return insertEnrollment(student.id, courseId, enrolledAt, completedAt);
}

let lessonCount = 0;

function insertLesson(courseId: number) {
  lessonCount += 1;
  const mod = testDb
    .insert(schema.modules)
    .values({ courseId, title: `Module ${lessonCount}`, position: lessonCount })
    .returning()
    .get();
  return testDb
    .insert(schema.lessons)
    .values({ moduleId: mod.id, title: `Lesson ${lessonCount}`, position: 1 })
    .returning()
    .get();
}

function insertWatch(userId: number, lessonId: number, createdAt: string) {
  testDb
    .insert(schema.videoWatchEvents)
    .values({ userId, lessonId, eventType: "play", positionSeconds: 0, createdAt })
    .run();
}

function insertLessonProgress(
  userId: number,
  lessonId: number,
  status: schema.LessonProgressStatus,
  completedAt: string | null
) {
  testDb
    .insert(schema.lessonProgress)
    .values({ userId, lessonId, status, completedAt })
    .run();
}

describe("analyticsService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  describe("readPeriod", () => {
    it("reads each valid period value", () => {
      expect(readPeriod("7d").key).toBe("7d");
      expect(readPeriod("30d").key).toBe("30d");
      expect(readPeriod("90d").key).toBe("90d");
      expect(readPeriod("12m").key).toBe("12m");
      expect(readPeriod("all").key).toBe("all");
    });

    it("falls back to 30d for missing or invalid values", () => {
      expect(readPeriod(null).key).toBe("30d");
      expect(readPeriod(undefined).key).toBe("30d");
      expect(readPeriod("").key).toBe("30d");
      expect(readPeriod("14d").key).toBe("30d");
      expect(readPeriod("ALL").key).toBe("30d");
    });

    it("groups daily for 7d and 30d, weekly for 90d, monthly for 12m and all", () => {
      expect(readPeriod("7d").grouping).toBe("day");
      expect(readPeriod("30d").grouping).toBe("day");
      expect(readPeriod("90d").grouping).toBe("week");
      expect(readPeriod("12m").grouping).toBe("month");
      expect(readPeriod("all").grouping).toBe("month");
    });
  });

  describe("getInstructorOverview revenue", () => {
    it("sums purchases dated within the period, from exactly 30 days before now up to now", () => {
      insertPurchase(base.course.id, 1000, "2026-10-29T12:00:00.000Z"); // first instant of 30d
      insertPurchase(base.course.id, 2500, "2026-11-28T11:59:00.000Z");
      insertPurchase(base.course.id, 9999, "2026-10-29T11:59:59.999Z"); // just before
      insertPurchase(base.course.id, 7777, "2026-11-28T12:00:01.000Z"); // after now

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.revenue.value).toBe(3500);
    });
  
    it("excludes other instructors' courses", () => {
      const other = insertInstructor("other@example.com");
      const otherCourse = insertCourse(other.id, schema.CourseStatus.Published);
      insertPurchase(base.course.id, 1000, "2026-11-20T10:00:00.000Z");
      insertPurchase(otherCourse.id, 5000, "2026-11-20T10:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.revenue.value).toBe(1000);
    });

    it("includes archived courses and excludes drafts", () => {
      const archived = insertCourse(base.instructor.id, schema.CourseStatus.Archived);
      const draft = insertCourse(base.instructor.id, schema.CourseStatus.Draft);
      insertPurchase(archived.id, 1200, "2026-11-20T10:00:00.000Z");
      insertPurchase(draft.id, 3000, "2026-11-20T10:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.revenue.value).toBe(1200);
    });

    it("counts a team purchase once at its full amount on its purchase date", () => {
      const { purchase } = createTeamPurchase(base.user.id, base.course.id, 20000, "US", 4);
      testDb
        .update(schema.purchases)
        .set({ createdAt: "2026-11-15T09:00:00.000Z" })
        .where(eq(schema.purchases.id, purchase.id))
        .run();

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.revenue.value).toBe(20000);
    });

    it("reports $0 for a free course", () => {
      const free = insertCourse(base.instructor.id, schema.CourseStatus.Published, 0);
      insertPurchase(free.id, 0, "2026-11-20T10:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.revenue.value).toBe(0);
    });
  });

  describe("getInstructorOverview previous period", () => {
    it("returns revenue for the equally long window immediately before a day-based period", () => {
      insertPurchase(base.course.id, 1000, "2026-11-01T10:00:00.000Z"); // current
      insertPurchase(base.course.id, 400, "2026-10-29T11:59:59.999Z"); // previous, last instant
      insertPurchase(base.course.id, 300, "2026-09-29T12:00:00.000Z"); // previous, first instant
      insertPurchase(base.course.id, 9000, "2026-09-29T11:59:59.999Z"); // before previous

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.revenue).toEqual({ value: 1000, previous: 700 });
    });

    it("uses the 7 days ending at now and the 7 days before for 7d, like active students", () => {
      insertPurchase(base.course.id, 100, "2026-11-21T12:00:00.000Z"); // current, first instant
      insertPurchase(base.course.id, 50, "2026-11-21T11:59:59.999Z"); // previous, last instant
      insertPurchase(base.course.id, 200, "2026-11-14T12:00:00.000Z"); // previous, first instant
      insertPurchase(base.course.id, 900, "2026-11-14T11:59:59.999Z"); // before previous

      const overview = getInstructorOverview(base.instructor.id, readPeriod("7d"), NOW);

      expect(overview.revenue).toEqual({ value: 100, previous: 250 });
    });

    it("uses the 12 calendar months ending at now and the 12 months before for 12m", () => {
      insertPurchase(base.course.id, 100, "2025-11-28T12:00:00.000Z"); // current, first instant
      insertPurchase(base.course.id, 300, "2025-11-28T11:59:59.999Z"); // previous, last instant
      insertPurchase(base.course.id, 200, "2024-11-28T12:00:00.000Z"); // previous, first instant
      insertPurchase(base.course.id, 900, "2024-11-28T11:59:59.999Z"); // before previous

      const overview = getInstructorOverview(base.instructor.id, readPeriod("12m"), NOW);

      expect(overview.revenue).toEqual({ value: 100, previous: 500 });
    });

    it("has no previous value for all time, and counts everything up to now", () => {
      insertPurchase(base.course.id, 100, "2020-01-15T00:00:00.000Z");
      insertPurchase(base.course.id, 200, "2026-11-28T08:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("all"), NOW);

      expect(overview.revenue).toEqual({ value: 300, previous: null });
    });
  });

  describe("getInstructorOverview revenue series", () => {
    it("has one zero-filled bucket per UTC day for 7d, with partial first and last days", () => {
      insertPurchase(base.course.id, 999, "2026-11-21T11:59:59.999Z"); // before the window
      insertPurchase(base.course.id, 100, "2026-11-21T12:00:00.000Z");
      insertPurchase(base.course.id, 250, "2026-11-25T18:00:00.000Z");
      insertPurchase(base.course.id, 50, "2026-11-25T19:00:00.000Z");
      insertPurchase(base.course.id, 75, "2026-11-28T11:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("7d"), NOW);

      expect(overview.revenueSeries).toEqual([
        { start: "2026-11-21", revenue: 100 },
        { start: "2026-11-22", revenue: 0 },
        { start: "2026-11-23", revenue: 0 },
        { start: "2026-11-24", revenue: 0 },
        { start: "2026-11-25", revenue: 300 },
        { start: "2026-11-26", revenue: 0 },
        { start: "2026-11-27", revenue: 0 },
        { start: "2026-11-28", revenue: 75 },
      ]);
      expect(overview.revenue.value).toBe(475);
    });

    it("has daily buckets from the window's first UTC day to today for 30d, totalling the revenue", () => {
      insertPurchase(base.course.id, 9999, "2026-10-29T05:00:00.000Z"); // before the window
      insertPurchase(base.course.id, 100, "2026-10-29T13:00:00.000Z");
      insertPurchase(base.course.id, 700, "2026-11-28T05:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);
      const series = overview.revenueSeries;

      expect(series).toHaveLength(31);
      expect(series[0]).toEqual({ start: "2026-10-29", revenue: 100 });
      expect(series[1]).toEqual({ start: "2026-10-30", revenue: 0 });
      expect(series[30]).toEqual({ start: "2026-11-28", revenue: 700 });
      expect(series.reduce((sum, b) => sum + b.revenue, 0)).toBe(800);
      expect(overview.revenue.value).toBe(800);
    });

    it("has 13 weekly buckets for 90d, starting on the period's first UTC day", () => {
      insertPurchase(base.course.id, 5000, "2026-08-30T11:59:59.999Z"); // before the window
      insertPurchase(base.course.id, 100, "2026-08-30T12:00:00.000Z"); // week 1
      insertPurchase(base.course.id, 200, "2026-09-05T23:59:59.999Z"); // week 1
      insertPurchase(base.course.id, 400, "2026-09-06T00:00:00.000Z"); // week 2
      insertPurchase(base.course.id, 800, "2026-11-28T10:00:00.000Z"); // week 13

      const overview = getInstructorOverview(base.instructor.id, readPeriod("90d"), NOW);
      const series = overview.revenueSeries;

      expect(series).toHaveLength(13);
      expect(series[0]).toEqual({ start: "2026-08-30", revenue: 300 });
      expect(series[1]).toEqual({ start: "2026-09-06", revenue: 400 });
      expect(series[2]).toEqual({ start: "2026-09-13", revenue: 0 });
      expect(series[12]).toEqual({ start: "2026-11-22", revenue: 800 });
      expect(overview.revenue.value).toBe(1500);
    });

    it("has monthly buckets from the window's first UTC month to this month for 12m", () => {
      insertPurchase(base.course.id, 999, "2025-11-28T11:59:59.999Z"); // before the window
      insertPurchase(base.course.id, 100, "2025-11-28T12:00:00.000Z");
      insertPurchase(base.course.id, 50, "2025-12-31T23:59:59.999Z");
      insertPurchase(base.course.id, 200, "2026-11-01T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("12m"), NOW);
      const series = overview.revenueSeries;

      expect(series).toHaveLength(13);
      expect(series[0]).toEqual({ start: "2025-11-01", revenue: 100 });
      expect(series[1]).toEqual({ start: "2025-12-01", revenue: 50 });
      expect(series[2]).toEqual({ start: "2026-01-01", revenue: 0 });
      expect(series[12]).toEqual({ start: "2026-11-01", revenue: 200 });
      expect(overview.revenue.value).toBe(350);
    });

    it("runs monthly from the earliest purchase's month for all time", () => {
      insertPurchase(base.course.id, 100, "2025-06-10T00:00:00.000Z");
      insertPurchase(base.course.id, 200, "2026-02-14T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("all"), NOW);
      const series = overview.revenueSeries;

      expect(series).toHaveLength(18); // Jun 2025 – Nov 2026
      expect(series[0]).toEqual({ start: "2025-06-01", revenue: 100 });
      expect(series[8]).toEqual({ start: "2026-02-01", revenue: 200 });
      expect(series[17]).toEqual({ start: "2026-11-01", revenue: 0 });
    });

    it("ignores draft-course purchases when finding the start of all time", () => {
      const draft = insertCourse(base.instructor.id, schema.CourseStatus.Draft);
      insertPurchase(draft.id, 100, "2020-01-01T00:00:00.000Z");
      insertPurchase(base.course.id, 200, "2026-10-05T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("all"), NOW);

      expect(overview.revenueSeries).toEqual([
        { start: "2026-10-01", revenue: 200 },
        { start: "2026-11-01", revenue: 0 },
      ]);
    });
  });

  describe("getInstructorOverview new enrollments", () => {
    it("counts enrollments dated within the period and the previous period", () => {
      enroll(base.course.id, "2026-10-29T12:00:00.000Z"); // first instant of 30d
      enroll(base.course.id, "2026-11-28T12:00:00.000Z"); // exactly now
      enroll(base.course.id, "2026-11-28T12:00:00.001Z"); // after now
      enroll(base.course.id, "2026-10-29T11:59:59.999Z"); // previous, last instant
      enroll(base.course.id, "2026-09-29T12:00:00.000Z"); // previous, first instant
      enroll(base.course.id, "2026-09-29T11:59:59.999Z"); // before previous

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.newEnrollments).toEqual({ value: 2, previous: 2 });
    });

    it("counts every enrollment up to now with no comparison for all time", () => {
      enroll(base.course.id, "2019-03-01T00:00:00.000Z");
      enroll(base.course.id, "2026-11-01T00:00:00.000Z");
      insertPurchase(base.course.id, 100, "2026-10-01T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("all"), NOW);

      expect(overview.newEnrollments).toEqual({ value: 2, previous: null });
    });

    it("excludes drafts and other instructors' courses", () => {
      const other = insertInstructor("other@example.com");
      const otherCourse = insertCourse(other.id, schema.CourseStatus.Published);
      const draft = insertCourse(base.instructor.id, schema.CourseStatus.Draft);
      const archived = insertCourse(base.instructor.id, schema.CourseStatus.Archived);
      enroll(otherCourse.id, "2026-11-25T00:00:00.000Z");
      enroll(draft.id, "2026-11-25T00:00:00.000Z");
      enroll(archived.id, "2026-11-25T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("7d"), NOW);

      expect(overview.newEnrollments).toEqual({ value: 1, previous: 0 });
    });
  });

  describe("getInstructorOverview active students", () => {
    it("counts each user once whether they watched, completed, or both", () => {
      const lesson = insertLesson(base.course.id);
      const watcher = insertStudent("watcher@example.com");
      const completer = insertStudent("completer@example.com");
      const both = insertStudent("both@example.com");
      insertWatch(watcher.id, lesson.id, "2026-11-27T10:00:00.000Z");
      insertWatch(watcher.id, lesson.id, "2026-11-27T11:00:00.000Z");
      insertLessonProgress(completer.id, lesson.id, schema.LessonProgressStatus.Completed, "2026-11-26T10:00:00.000Z");
      insertWatch(both.id, lesson.id, "2026-11-25T10:00:00.000Z");
      insertLessonProgress(both.id, lesson.id, schema.LessonProgressStatus.Completed, "2026-11-25T11:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.activeStudents).toEqual({ value: 3, previous: 0 });
    });

    it("uses the 7 days ending at now and the 7 days before, whatever the period", () => {
      const lesson = insertLesson(base.course.id);
      const current = insertStudent("current@example.com");
      const edge = insertStudent("edge@example.com");
      const previous = insertStudent("previous@example.com");
      const older = insertStudent("older@example.com");
      const future = insertStudent("future@example.com");
      insertWatch(current.id, lesson.id, "2026-11-28T12:00:00.000Z"); // exactly now
      insertWatch(edge.id, lesson.id, "2026-11-21T12:00:00.000Z"); // first instant of current 7 days
      insertWatch(previous.id, lesson.id, "2026-11-21T11:59:59.999Z"); // previous, last instant
      insertLessonProgress(previous.id, lesson.id, schema.LessonProgressStatus.Completed, "2026-11-14T12:00:00.000Z");
      insertWatch(older.id, lesson.id, "2026-11-14T11:59:59.999Z"); // before previous
      insertWatch(future.id, lesson.id, "2026-11-28T12:00:00.001Z"); // after now

      for (const key of ["7d", "90d", "all"]) {
        const overview = getInstructorOverview(base.instructor.id, readPeriod(key), NOW);
        expect(overview.activeStudents).toEqual({ value: 2, previous: 1 });
      }
    });

    it("ignores lessons not marked complete and progress without a completion date", () => {
      const lesson = insertLesson(base.course.id);
      const started = insertStudent("started@example.com");
      const undated = insertStudent("undated@example.com");
      insertLessonProgress(started.id, lesson.id, schema.LessonProgressStatus.InProgress, "2026-11-27T10:00:00.000Z");
      insertLessonProgress(undated.id, lesson.id, schema.LessonProgressStatus.Completed, null);

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.activeStudents).toEqual({ value: 0, previous: 0 });
    });

    it("excludes drafts and other instructors' courses", () => {
      const other = insertInstructor("other@example.com");
      const otherLesson = insertLesson(insertCourse(other.id, schema.CourseStatus.Published).id);
      const draftLesson = insertLesson(insertCourse(base.instructor.id, schema.CourseStatus.Draft).id);
      const archivedLesson = insertLesson(insertCourse(base.instructor.id, schema.CourseStatus.Archived).id);
      const a = insertStudent("a@example.com");
      const b = insertStudent("b@example.com");
      const c = insertStudent("c@example.com");
      insertWatch(a.id, otherLesson.id, "2026-11-27T10:00:00.000Z");
      insertLessonProgress(b.id, draftLesson.id, schema.LessonProgressStatus.Completed, "2026-11-27T10:00:00.000Z");
      insertWatch(c.id, archivedLesson.id, "2026-11-27T10:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.activeStudents).toEqual({ value: 1, previous: 0 });
    });
  });

  describe("getInstructorOverview completion", () => {
    it("divides completed enrollments by all enrollments, and averages enrolled-to-completed time", () => {
      enroll(base.course.id, "2026-01-01T00:00:00.000Z", "2026-01-03T00:00:00.000Z"); // 2 days
      enroll(base.course.id, "2025-06-01T00:00:00.000Z", "2025-06-05T00:00:00.000Z"); // 4 days
      enroll(base.course.id, "2026-11-01T00:00:00.000Z");
      enroll(base.course.id, "2026-11-20T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.completionRate).toBe(0.5);
      expect(overview.averageTimeToCompleteMs).toBe(3 * 86_400_000);
    });

    it("does not change with the period", () => {
      enroll(base.course.id, "2020-01-01T00:00:00.000Z", "2020-01-02T00:00:00.000Z");
      enroll(base.course.id, "2026-11-27T00:00:00.000Z");

      for (const key of ["7d", "30d", "90d", "12m", "all"]) {
        const overview = getInstructorOverview(base.instructor.id, readPeriod(key), NOW);
        expect(overview.completionRate).toBe(0.5);
        expect(overview.averageTimeToCompleteMs).toBe(86_400_000);
      }
    });

    it("excludes drafts and other instructors' courses", () => {
      const other = insertInstructor("other@example.com");
      const otherCourse = insertCourse(other.id, schema.CourseStatus.Published);
      const draft = insertCourse(base.instructor.id, schema.CourseStatus.Draft);
      const archived = insertCourse(base.instructor.id, schema.CourseStatus.Archived);
      enroll(otherCourse.id, "2026-01-01T00:00:00.000Z", "2026-01-11T00:00:00.000Z");
      enroll(draft.id, "2026-01-01T00:00:00.000Z", "2026-01-11T00:00:00.000Z");
      enroll(draft.id, "2026-01-01T00:00:00.000Z");
      enroll(archived.id, "2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z");
      enroll(base.course.id, "2026-01-01T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.completionRate).toBe(0.5);
      expect(overview.averageTimeToCompleteMs).toBe(86_400_000);
    });

    it("has no average when enrollments exist but none are complete", () => {
      enroll(base.course.id, "2026-11-01T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.completionRate).toBe(0);
      expect(overview.averageTimeToCompleteMs).toBeNull();
    });
  });

  describe("getInstructorOverview course rows", () => {
    it("lists each published and archived course, and leaves out drafts and other instructors' courses", () => {
      const other = insertInstructor("other@example.com");
      insertCourse(other.id, schema.CourseStatus.Published);
      insertCourse(base.instructor.id, schema.CourseStatus.Draft);
      const archived = insertCourse(base.instructor.id, schema.CourseStatus.Archived);

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.courses.map((row) => [row.courseId, row.title, row.status])).toEqual([
        [archived.id, archived.title, schema.CourseStatus.Archived],
        [base.course.id, "Test Course", schema.CourseStatus.Published],
      ]);
    });

    it("gives each course its own revenue for the period, and $0 for a free course", () => {
      const second = insertCourse(base.instructor.id, schema.CourseStatus.Published);
      const free = insertCourse(base.instructor.id, schema.CourseStatus.Published, 0);
      insertPurchase(base.course.id, 1000, "2026-10-29T12:00:00.000Z"); // first instant of 30d
      insertPurchase(base.course.id, 2500, "2026-11-28T12:00:00.000Z"); // exactly now
      insertPurchase(base.course.id, 9999, "2026-10-29T11:59:59.999Z"); // previous period
      insertPurchase(second.id, 700, "2026-11-15T00:00:00.000Z");
      enroll(free.id, "2026-11-15T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);
      const revenue = Object.fromEntries(overview.courses.map((row) => [row.courseId, row.revenue]));

      expect(revenue).toEqual({ [base.course.id]: 3500, [second.id]: 700, [free.id]: 0 });
      expect(overview.revenue.value).toBe(4200);
    });

    it("gives each course its own new enrollments for the period", () => {
      const second = insertCourse(base.instructor.id, schema.CourseStatus.Archived);
      enroll(base.course.id, "2026-10-29T12:00:00.000Z"); // first instant of 30d
      enroll(base.course.id, "2026-11-28T12:00:00.000Z"); // exactly now
      enroll(base.course.id, "2026-10-29T11:59:59.999Z"); // previous period
      enroll(second.id, "2026-11-01T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);
      const enrolled = Object.fromEntries(
        overview.courses.map((row) => [row.courseId, row.newEnrollments])
      );

      expect(enrolled).toEqual({ [base.course.id]: 2, [second.id]: 1 });
      expect(overview.newEnrollments.value).toBe(3);
    });

    it("counts all-time enrollments from the earliest enrollment, even before any sale", () => {
      insertPurchase(base.course.id, 1000, "2026-06-01T00:00:00.000Z");
      enroll(base.course.id, "2024-03-01T00:00:00.000Z");
      enroll(base.course.id, "2026-11-01T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("all"), NOW);

      expect(overview.courses[0].newEnrollments).toBe(2);
      expect(overview.courses[0].revenue).toBe(1000);
    });

    it("gives each course its all-time completion rate, and none for a course with no enrollments", () => {
      const second = insertCourse(base.instructor.id, schema.CourseStatus.Published);
      const empty = insertCourse(base.instructor.id, schema.CourseStatus.Published);
      enroll(base.course.id, "2020-01-01T00:00:00.000Z", "2020-01-02T00:00:00.000Z");
      enroll(base.course.id, "2026-11-01T00:00:00.000Z", "2026-11-02T00:00:00.000Z");
      enroll(base.course.id, "2026-11-01T00:00:00.000Z");
      enroll(base.course.id, "2026-11-27T00:00:00.000Z");
      enroll(second.id, "2026-11-01T00:00:00.000Z");

      for (const key of ["7d", "all"]) {
        const overview = getInstructorOverview(base.instructor.id, readPeriod(key), NOW);
        const rates = Object.fromEntries(
          overview.courses.map((row) => [row.courseId, row.completionRate])
        );

        expect(rates).toEqual({ [base.course.id]: 0.5, [second.id]: 0, [empty.id]: null });
      }
    });

    it("gives each course its active students over the last 7 days, whatever the period", () => {
      const second = insertCourse(base.instructor.id, schema.CourseStatus.Published);
      const quiet = insertCourse(base.instructor.id, schema.CourseStatus.Published);
      const lesson = insertLesson(base.course.id);
      const otherLesson = insertLesson(base.course.id);
      const secondLesson = insertLesson(second.id);
      const both = insertStudent("both@example.com");
      const watcher = insertStudent("watcher@example.com");
      const stale = insertStudent("stale@example.com");
      // `both` is active in both courses and counted once in each.
      insertWatch(both.id, lesson.id, "2026-11-27T10:00:00.000Z");
      insertLessonProgress(both.id, otherLesson.id, schema.LessonProgressStatus.Completed, "2026-11-26T10:00:00.000Z");
      insertWatch(both.id, secondLesson.id, "2026-11-21T12:00:00.000Z"); // first instant of the 7 days
      insertWatch(watcher.id, lesson.id, "2026-11-28T12:00:00.000Z"); // exactly now
      insertWatch(stale.id, secondLesson.id, "2026-11-21T11:59:59.999Z"); // the 7 days before

      for (const key of ["30d", "all"]) {
        const overview = getInstructorOverview(base.instructor.id, readPeriod(key), NOW);
        const active = Object.fromEntries(
          overview.courses.map((row) => [row.courseId, row.activeStudents])
        );

        expect(active).toEqual({ [base.course.id]: 2, [second.id]: 1, [quiet.id]: 0 });
        expect(overview.activeStudents.value).toBe(2);
      }
    });
  });

  describe("getInstructorOverview with no data", () => {
    it("reports no included courses, and zeros, for an instructor with only drafts", () => {
      const newcomer = insertInstructor("new@example.com");
      insertCourse(newcomer.id, schema.CourseStatus.Draft);

      const overview = getInstructorOverview(newcomer.id, readPeriod("7d"), NOW);

      expect(overview.hasCourses).toBe(false);
      expect(overview.revenue).toEqual({ value: 0, previous: 0 });
      expect(overview.revenueSeries).toHaveLength(8);
      expect(overview.revenueSeries.every((b) => b.revenue === 0)).toBe(true);
    });

    it("reports courses but zero revenue for an instructor with no sales", () => {
      const overview = getInstructorOverview(base.instructor.id, readPeriod("all"), NOW);

      expect(overview.hasCourses).toBe(true);
      expect(overview.revenue).toEqual({ value: 0, previous: null });
      expect(overview.revenueSeries).toEqual([{ start: "2026-11-01", revenue: 0 }]);
    });

    it("has zero counts and no rate or average for an instructor with no enrollments", () => {
      for (const key of ["30d", "all"]) {
        const overview = getInstructorOverview(base.instructor.id, readPeriod(key), NOW);

        expect(overview.newEnrollments.value).toBe(0);
        expect(overview.activeStudents).toEqual({ value: 0, previous: 0 });
        expect(overview.completionRate).toBeNull();
        expect(overview.averageTimeToCompleteMs).toBeNull();
      }
    });
  });
});
