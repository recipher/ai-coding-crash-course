import { describe, it, expect, beforeEach, vi } from "vitest";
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
import { getCourseAnalytics, getInstructorOverview } from "./analyticsService";
import { redeemCoupon } from "./couponService";
import { createTeamPurchase } from "./purchaseService";

// Saturday 28 Nov 2026, midday UTC.
const NOW = new Date("2026-11-28T12:00:00.000Z");
const THIRTY_DAYS = readPeriod("30d");

let counter = 0;

function insertUser(role = schema.UserRole.Student) {
  counter += 1;
  return testDb
    .insert(schema.users)
    .values({ name: `User ${counter}`, email: `user${counter}@example.com`, role })
    .returning()
    .get();
}

function insertCourse(instructorId: number, status: schema.CourseStatus) {
  counter += 1;
  return testDb
    .insert(schema.courses)
    .values({
      title: `Course ${counter}`,
      slug: `course-${counter}`,
      description: "A course",
      salesCopy: "Sales copy",
      instructorId,
      categoryId: base.category.id,
      status,
      price: 5000,
    })
    .returning()
    .get();
}

function insertModule(courseId: number, title: string, position: number) {
  return testDb
    .insert(schema.modules)
    .values({ courseId, title, position })
    .returning()
    .get();
}

function insertLesson(moduleId: number, title: string, position: number) {
  return testDb
    .insert(schema.lessons)
    .values({ moduleId, title, position })
    .returning()
    .get();
}

function enroll(userId: number, courseId: number) {
  testDb.insert(schema.enrollments).values({ userId, courseId }).run();
}

function complete(userId: number, lessonId: number) {
  testDb
    .insert(schema.lessonProgress)
    .values({
      userId,
      lessonId,
      status: schema.LessonProgressStatus.Completed,
      completedAt: "2026-11-01T00:00:00.000Z",
    })
    .run();
}

describe("getCourseAnalytics", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  describe("access", () => {
    it("rejects a course the instructor doesn't own", () => {
      const other = insertUser(schema.UserRole.Instructor);

      expect(getCourseAnalytics(other.id, base.course.id, THIRTY_DAYS, NOW)).toBeNull();
    });

    it("rejects a draft course, even for its owner", () => {
      const draft = insertCourse(base.instructor.id, schema.CourseStatus.Draft);

      expect(getCourseAnalytics(base.instructor.id, draft.id, THIRTY_DAYS, NOW)).toBeNull();
    });

    it("rejects a course that doesn't exist", () => {
      expect(getCourseAnalytics(base.instructor.id, 9999, THIRTY_DAYS, NOW)).toBeNull();
    });

    it("returns analytics for an owned published or archived course", () => {
      const archived = insertCourse(base.instructor.id, schema.CourseStatus.Archived);

      expect(
        getCourseAnalytics(base.instructor.id, base.course.id, THIRTY_DAYS, NOW)?.course.id
      ).toBe(base.course.id);
      expect(
        getCourseAnalytics(base.instructor.id, archived.id, THIRTY_DAYS, NOW)?.course.id
      ).toBe(archived.id);
    });
  });

  describe("funnel", () => {
    it("lists lessons by module then lesson position, grouped by module, counting enrolled completions", () => {
      // Inserted out of order so ids don't match positions.
      const second = insertModule(base.course.id, "Second", 2);
      const first = insertModule(base.course.id, "First", 1);
      const s1 = insertLesson(second.id, "S1", 1);
      const f2 = insertLesson(first.id, "F2", 2);
      const f1 = insertLesson(first.id, "F1", 1);

      const [a, b, c, outsider] = [insertUser(), insertUser(), insertUser(), insertUser()];
      for (const u of [a, b, c]) enroll(u.id, base.course.id);
      for (const u of [a, b, c]) complete(u.id, f1.id);
      complete(a.id, f2.id);
      complete(b.id, f2.id);
      complete(a.id, s1.id);
      // Not enrolled (e.g. an unredeemed seat or lapsed access): ignored.
      complete(outsider.id, f1.id);
      complete(outsider.id, s1.id);

      const analytics = getCourseAnalytics(base.instructor.id, base.course.id, THIRTY_DAYS, NOW)!;

      expect(analytics.enrolledStudents).toBe(3);
      expect(analytics.funnel).toEqual([
        {
          moduleId: first.id,
          moduleTitle: "First",
          lessons: [
            { lessonId: f1.id, title: "F1", completed: 3 },
            { lessonId: f2.id, title: "F2", completed: 2 },
          ],
        },
        {
          moduleId: second.id,
          moduleTitle: "Second",
          lessons: [{ lessonId: s1.id, title: "S1", completed: 1 }],
        },
      ]);
    });

    it("ignores lessons in progress and other courses' lessons", () => {
      const mod = insertModule(base.course.id, "Only", 1);
      const lesson = insertLesson(mod.id, "L1", 1);
      const otherCourse = insertCourse(base.instructor.id, schema.CourseStatus.Published);
      insertLesson(insertModule(otherCourse.id, "Elsewhere", 1).id, "X", 1);
      const student = insertUser();
      enroll(student.id, base.course.id);
      testDb
        .insert(schema.lessonProgress)
        .values({ userId: student.id, lessonId: lesson.id, status: schema.LessonProgressStatus.InProgress })
        .run();

      const analytics = getCourseAnalytics(base.instructor.id, base.course.id, THIRTY_DAYS, NOW)!;

      expect(analytics.funnel).toEqual([
        { moduleId: mod.id, moduleTitle: "Only", lessons: [{ lessonId: lesson.id, title: "L1", completed: 0 }] },
      ]);
    });

    it("is empty with no enrolled students for a course without lessons", () => {
      const analytics = getCourseAnalytics(base.instructor.id, base.course.id, THIRTY_DAYS, NOW)!;

      expect(analytics.enrolledStudents).toBe(0);
      expect(analytics.funnel).toEqual([]);
    });
  });

  describe("quizzes", () => {
    function insertQuiz(lessonId: number, title: string) {
      return testDb
        .insert(schema.quizzes)
        .values({ lessonId, title, passingScore: 0.7 })
        .returning()
        .get();
    }

    function attempt(userId: number, quizId: number, passed: boolean) {
      testDb
        .insert(schema.quizAttempts)
        .values({ userId, quizId, score: passed ? 0.9 : 0.3, passed })
        .run();
    }

    it("counts attempters and best-attempt passes per quiz, in course order", () => {
      const second = insertModule(base.course.id, "Second", 2);
      const first = insertModule(base.course.id, "First", 1);
      const laterQuiz = insertQuiz(insertLesson(second.id, "S1", 1).id, "Later quiz");
      const earlyQuiz = insertQuiz(insertLesson(first.id, "F1", 1).id, "Early quiz");
      const [a, b, c] = [insertUser(), insertUser(), insertUser()];
      attempt(a.id, earlyQuiz.id, false);
      attempt(a.id, earlyQuiz.id, true); // fail then pass: one pass
      attempt(b.id, earlyQuiz.id, true);
      attempt(b.id, earlyQuiz.id, true); // passed twice: still one pass
      attempt(c.id, earlyQuiz.id, false);
      attempt(c.id, earlyQuiz.id, false);
      attempt(a.id, laterQuiz.id, false);

      const analytics = getCourseAnalytics(base.instructor.id, base.course.id, THIRTY_DAYS, NOW)!;

      expect(analytics.quizzes).toEqual([
        { quizId: earlyQuiz.id, title: "Early quiz", lessonTitle: "F1", attempted: 3, passed: 2 },
        { quizId: laterQuiz.id, title: "Later quiz", lessonTitle: "S1", attempted: 1, passed: 0 },
      ]);
    });

    it("includes a quiz nobody has attempted, and leaves out other courses' quizzes", () => {
      const mod = insertModule(base.course.id, "Only", 1);
      const quiz = insertQuiz(insertLesson(mod.id, "L1", 1).id, "Untouched");
      const otherCourse = insertCourse(base.instructor.id, schema.CourseStatus.Published);
      const otherQuiz = insertQuiz(
        insertLesson(insertModule(otherCourse.id, "M", 1).id, "X", 1).id,
        "Elsewhere"
      );
      attempt(insertUser().id, otherQuiz.id, true);

      const analytics = getCourseAnalytics(base.instructor.id, base.course.id, THIRTY_DAYS, NOW)!;

      expect(analytics.quizzes).toEqual([
        { quizId: quiz.id, title: "Untouched", lessonTitle: "L1", attempted: 0, passed: 0 },
      ]);
    });
  });

  describe("revenue by country", () => {
    function purchase(
      courseId: number,
      amountPaid: number,
      country: string | null,
      createdAt: string
    ) {
      return testDb
        .insert(schema.purchases)
        .values({ userId: base.user.id, courseId, amountPaid, country, createdAt })
        .returning()
        .get();
    }

    it("groups the period's purchases by buyer country, largest first, respecting period boundaries", () => {
      purchase(base.course.id, 1000, "US", "2026-10-29T12:00:00.000Z"); // first instant of 30d
      purchase(base.course.id, 2000, "US", "2026-11-28T12:00:00.000Z"); // exactly now
      purchase(base.course.id, 4000, "IN", "2026-11-10T00:00:00.000Z");
      purchase(base.course.id, 500, "BR", "2026-11-11T00:00:00.000Z");
      purchase(base.course.id, 9000, "US", "2026-10-29T11:59:59.999Z"); // just before
      purchase(base.course.id, 9000, "IN", "2026-11-28T12:00:00.001Z"); // after now
      const otherCourse = insertCourse(base.instructor.id, schema.CourseStatus.Published);
      purchase(otherCourse.id, 7000, "DE", "2026-11-12T00:00:00.000Z");

      const analytics = getCourseAnalytics(base.instructor.id, base.course.id, THIRTY_DAYS, NOW)!;

      expect(analytics.revenueByCountry).toEqual([
        { country: "IN", revenue: 4000, purchases: 1 },
        { country: "US", revenue: 3000, purchases: 2 },
        { country: "BR", revenue: 500, purchases: 1 },
      ]);
      expect(analytics.revenue).toBe(7500);
    });

    it("counts a team purchase once at its full amount, and keeps unknown countries", () => {
      const team = testDb.insert(schema.teams).values({}).returning().get();
      const teamPurchase = purchase(base.course.id, 20000, "GB", "2026-11-15T09:00:00.000Z");
      for (const code of ["A", "B", "C", "D"]) {
        testDb
          .insert(schema.coupons)
          .values({ teamId: team.id, courseId: base.course.id, code, purchaseId: teamPurchase.id })
          .run();
      }
      purchase(base.course.id, 300, null, "2026-11-16T09:00:00.000Z");

      const analytics = getCourseAnalytics(base.instructor.id, base.course.id, THIRTY_DAYS, NOW)!;

      expect(analytics.revenueByCountry).toEqual([
        { country: "GB", revenue: 20000, purchases: 1 },
        { country: null, revenue: 300, purchases: 1 },
      ]);
      expect(analytics.revenue).toBe(20300);
    });

    it("totals the same as the course's revenue in the overview for each period", () => {
      purchase(base.course.id, 1000, "US", "2026-11-27T00:00:00.000Z");
      purchase(base.course.id, 2000, "IN", "2026-11-01T00:00:00.000Z");
      purchase(base.course.id, 4000, "BR", "2026-09-15T00:00:00.000Z");
      purchase(base.course.id, 8000, "GB", "2026-03-01T00:00:00.000Z");
      purchase(base.course.id, 16000, "US", "2023-01-01T00:00:00.000Z");
      const otherCourse = insertCourse(base.instructor.id, schema.CourseStatus.Published);
      purchase(otherCourse.id, 32000, "DE", "2026-11-27T00:00:00.000Z");

      const expected = { "7d": 1000, "30d": 3000, "90d": 7000, "12m": 15000, all: 31000 };
      for (const [key, total] of Object.entries(expected)) {
        const period = readPeriod(key);
        const analytics = getCourseAnalytics(base.instructor.id, base.course.id, period, NOW)!;
        const overviewRow = getInstructorOverview(base.instructor.id, period, NOW).courses.find(
          (row) => row.courseId === base.course.id
        )!;

        expect(analytics.revenue).toBe(total);
        expect(overviewRow.revenue).toBe(total);
      }
    });

    it("covers everything up to now for all time", () => {
      purchase(base.course.id, 100, "US", "2019-03-01T00:00:00.000Z");
      purchase(base.course.id, 200, "US", "2026-11-28T00:00:00.000Z");

      const analytics = getCourseAnalytics(base.instructor.id, base.course.id, readPeriod("all"), NOW)!;

      expect(analytics.revenueByCountry).toEqual([{ country: "US", revenue: 300, purchases: 2 }]);
    });

    it("is empty with zero revenue when nothing sold in the period", () => {
      purchase(base.course.id, 100, "US", "2026-01-01T00:00:00.000Z");

      const analytics = getCourseAnalytics(base.instructor.id, base.course.id, readPeriod("7d"), NOW)!;

      expect(analytics.revenueByCountry).toEqual([]);
      expect(analytics.revenue).toBe(0);
    });
  });

  describe("team seats", () => {
    it("counts the course's team-purchase coupons as sold, and redeemed ones as redeemed", () => {
      const buyer = insertUser();
      const otherCourse = insertCourse(base.instructor.id, schema.CourseStatus.Published);
      createTeamPurchase(buyer.id, base.course.id, 20000, "US", 3);
      const { coupons } = createTeamPurchase(buyer.id, base.course.id, 10000, "US", 2);
      createTeamPurchase(buyer.id, otherCourse.id, 50000, "US", 10);
      redeemCoupon(coupons[0].code, insertUser().id, "US");

      const analytics = getCourseAnalytics(base.instructor.id, base.course.id, THIRTY_DAYS, NOW)!;

      expect(analytics.seats).toEqual({ sold: 5, redeemed: 1 });
    });

    it("reports zero seats without team purchases", () => {
      const analytics = getCourseAnalytics(base.instructor.id, base.course.id, THIRTY_DAYS, NOW)!;

      expect(analytics.seats).toEqual({ sold: 0, redeemed: 0 });
    });
  });
});
