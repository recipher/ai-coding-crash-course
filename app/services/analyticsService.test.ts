import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

import { getInstructorOverview } from "./analyticsService";
import { createTeamPurchase } from "./purchaseService";
import { redeemCoupon } from "./couponService";

// Mid-afternoon on a Monday, so day boundaries are exercised.
const NOW = new Date("2026-06-15T15:30:00.000Z");

let slugCounter = 0;

function addCourse(
  overrides: Partial<typeof schema.courses.$inferInsert> = {}
) {
  slugCounter += 1;
  return testDb
    .insert(schema.courses)
    .values({
      title: `Course ${slugCounter}`,
      slug: `course-${slugCounter}`,
      description: "A course",
      salesCopy: "Sales copy",
      instructorId: base.instructor.id,
      categoryId: base.category.id,
      status: schema.CourseStatus.Published,
      price: 5000,
      ...overrides,
    })
    .returning()
    .get();
}

function addPurchase(courseId: number, amountPaid: number, createdAt: string) {
  return testDb
    .insert(schema.purchases)
    .values({ userId: base.user.id, courseId, amountPaid, createdAt })
    .returning()
    .get();
}

let userCounter = 0;

function addStudent() {
  userCounter += 1;
  return testDb
    .insert(schema.users)
    .values({
      name: `Student ${userCounter}`,
      email: `student-${userCounter}@example.com`,
      role: schema.UserRole.Student,
    })
    .returning()
    .get();
}

function addEnrollment(
  courseId: number,
  enrolledAt: string,
  completedAt: string | null = null,
  userId = addStudent().id
) {
  return testDb
    .insert(schema.enrollments)
    .values({ userId, courseId, enrolledAt, completedAt })
    .returning()
    .get();
}

function addLesson(courseId: number) {
  const mod = testDb
    .insert(schema.modules)
    .values({ courseId, title: "Module", position: 1 })
    .returning()
    .get();
  return testDb
    .insert(schema.lessons)
    .values({ moduleId: mod.id, title: "Lesson", position: 1 })
    .returning()
    .get();
}

function addWatchEvent(userId: number, lessonId: number, createdAt: string) {
  testDb
    .insert(schema.videoWatchEvents)
    .values({ userId, lessonId, eventType: "play", positionSeconds: 0, createdAt })
    .run();
}

function addLessonCompletion(
  userId: number,
  lessonId: number,
  completedAt: string | null
) {
  testDb
    .insert(schema.lessonProgress)
    .values({
      userId,
      lessonId,
      status: schema.LessonProgressStatus.Completed,
      completedAt,
    })
    .run();
}

function addOtherInstructorsCourse() {
  const other = testDb
    .insert(schema.users)
    .values({
      name: "Other Instructor",
      email: `other-${(userCounter += 1)}@example.com`,
      role: schema.UserRole.Instructor,
    })
    .returning()
    .get();
  return addCourse({ instructorId: other.id });
}

describe("getInstructorOverview", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  describe("revenue", () => {
    it("sums purchases of the instructor's published and archived courses in the period", () => {
      const archived = addCourse({ status: schema.CourseStatus.Archived });
      addPurchase(base.course.id, 5000, "2026-06-10T09:00:00.000Z");
      addPurchase(archived.id, 2500, "2026-06-01T09:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.revenue.current).toBe(7500);
    });

    it("excludes draft courses and other instructors' courses", () => {
      const draft = addCourse({ status: schema.CourseStatus.Draft });
      const other = testDb
        .insert(schema.users)
        .values({
          name: "Other",
          email: "other@example.com",
          role: schema.UserRole.Instructor,
        })
        .returning()
        .get();
      const othersCourse = addCourse({ instructorId: other.id });
      addPurchase(base.course.id, 1000, "2026-06-10T09:00:00.000Z");
      addPurchase(draft.id, 9999, "2026-06-10T09:00:00.000Z");
      addPurchase(othersCourse.id, 8888, "2026-06-10T09:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.revenue.current).toBe(1000);
    });

    it("counts a team purchase once, at its full amount, on its purchase date", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-06-10T09:00:00.000Z"));
      const { coupons } = createTeamPurchase(
        base.user.id,
        base.course.id,
        15000,
        "US",
        3
      );
      vi.setSystemTime(new Date("2026-06-12T09:00:00.000Z"));
      const redeemer = testDb
        .insert(schema.users)
        .values({
          name: "Teammate",
          email: "teammate@example.com",
          role: schema.UserRole.Student,
        })
        .returning()
        .get();
      redeemCoupon(coupons[0].code, redeemer.id, "US");
      vi.useRealTimers();

      const overview = getInstructorOverview(base.instructor.id, "7d", NOW);

      expect(overview.revenue.current).toBe(15000);
    });

    it("reports $0 for free courses", () => {
      const free = addCourse({ price: 0 });
      addPurchase(free.id, 0, "2026-06-10T09:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.revenue.current).toBe(0);
    });
  });

  describe("previous period", () => {
    it("splits 30d at UTC midnight 30 days back, with the prior 30 days as the previous period", () => {
      addPurchase(base.course.id, 100, "2026-05-17T00:00:00.000Z"); // first instant of current
      addPurchase(base.course.id, 200, "2026-05-16T23:59:59.999Z"); // last instant of previous
      addPurchase(base.course.id, 400, "2026-04-17T00:00:00.000Z"); // first instant of previous
      addPurchase(base.course.id, 800, "2026-04-16T23:59:59.999Z"); // before both

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.revenue.current).toBe(100);
      expect(overview.revenue.previous).toBe(600);
    });

    it("uses calendar months for 12m: this month and the 11 before, against the 12 before that", () => {
      addPurchase(base.course.id, 100, "2025-07-01T00:00:00.000Z");
      addPurchase(base.course.id, 200, "2026-06-15T10:00:00.000Z");
      addPurchase(base.course.id, 400, "2025-06-30T23:59:59.999Z");
      addPurchase(base.course.id, 800, "2024-07-01T00:00:00.000Z");
      addPurchase(base.course.id, 1600, "2024-06-30T23:59:59.999Z");

      const overview = getInstructorOverview(base.instructor.id, "12m", NOW);

      expect(overview.revenue.current).toBe(300);
      expect(overview.revenue.previous).toBe(1200);
    });

    it("compares 7d against the 7 days before", () => {
      addPurchase(base.course.id, 100, "2026-06-09T00:00:00.000Z");
      addPurchase(base.course.id, 200, "2026-06-02T00:00:00.000Z");
      addPurchase(base.course.id, 400, "2026-06-01T23:59:59.999Z");

      const overview = getInstructorOverview(base.instructor.id, "7d", NOW);

      expect(overview.revenue.current).toBe(100);
      expect(overview.revenue.previous).toBe(200);
    });

    it("has no previous period for all time, and counts every purchase", () => {
      addPurchase(base.course.id, 100, "2019-01-01T00:00:00.000Z");
      addPurchase(base.course.id, 200, "2026-06-15T10:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "all", NOW);

      expect(overview.revenue.current).toBe(300);
      expect(overview.revenue.previous).toBeNull();
    });
  });

  describe("revenue series", () => {
    it("groups 7d by day, zero-filling days without sales", () => {
      addPurchase(base.course.id, 1000, "2026-06-09T00:00:00.000Z");
      addPurchase(base.course.id, 500, "2026-06-12T08:00:00.000Z");
      addPurchase(base.course.id, 250, "2026-06-12T22:00:00.000Z");
      addPurchase(base.course.id, 300, "2026-06-15T15:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "7d", NOW);

      expect(overview.grouping).toBe("day");
      expect(overview.series).toEqual([
        { date: "2026-06-09", revenue: 1000 },
        { date: "2026-06-10", revenue: 0 },
        { date: "2026-06-11", revenue: 0 },
        { date: "2026-06-12", revenue: 750 },
        { date: "2026-06-13", revenue: 0 },
        { date: "2026-06-14", revenue: 0 },
        { date: "2026-06-15", revenue: 300 },
      ]);
    });

    it("groups 30d into 30 daily buckets totalling the revenue figure", () => {
      addPurchase(base.course.id, 1000, "2026-05-17T00:00:00.000Z");
      addPurchase(base.course.id, 2000, "2026-06-01T12:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.grouping).toBe("day");
      expect(overview.series).toHaveLength(30);
      expect(overview.series[0]).toEqual({ date: "2026-05-17", revenue: 1000 });
      expect(overview.series[29]).toEqual({ date: "2026-06-15", revenue: 0 });
      expect(sumSeries(overview.series)).toBe(3000);
      expect(sumSeries(overview.series)).toBe(overview.revenue.current);
    });

    it("groups 90d into 13 weekly buckets starting at the period start", () => {
      addPurchase(base.course.id, 1000, "2026-03-18T00:00:00.000Z");
      addPurchase(base.course.id, 2000, "2026-03-24T23:59:59.999Z");
      addPurchase(base.course.id, 4000, "2026-03-25T00:00:00.000Z");
      addPurchase(base.course.id, 8000, "2026-06-15T15:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "90d", NOW);

      expect(overview.grouping).toBe("week");
      expect(overview.series).toHaveLength(13);
      expect(overview.series[0]).toEqual({ date: "2026-03-18", revenue: 3000 });
      expect(overview.series[1]).toEqual({ date: "2026-03-25", revenue: 4000 });
      expect(overview.series[12]).toEqual({
        date: "2026-06-10",
        revenue: 8000,
      });
      expect(sumSeries(overview.series)).toBe(overview.revenue.current);
    });

    it("groups 12m into 12 calendar months ending this month", () => {
      addPurchase(base.course.id, 1000, "2025-07-31T23:00:00.000Z");
      addPurchase(base.course.id, 2000, "2026-06-01T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "12m", NOW);

      expect(overview.grouping).toBe("month");
      expect(overview.series.map((b) => b.date)).toEqual([
        "2025-07-01",
        "2025-08-01",
        "2025-09-01",
        "2025-10-01",
        "2025-11-01",
        "2025-12-01",
        "2026-01-01",
        "2026-02-01",
        "2026-03-01",
        "2026-04-01",
        "2026-05-01",
        "2026-06-01",
      ]);
      expect(overview.series[0].revenue).toBe(1000);
      expect(overview.series[11].revenue).toBe(2000);
      expect(sumSeries(overview.series)).toBe(3000);
    });

    it("groups all time by month from the earliest relevant purchase", () => {
      const draft = addCourse({ status: schema.CourseStatus.Draft });
      addPurchase(draft.id, 9999, "2024-01-10T00:00:00.000Z"); // ignored: draft
      addPurchase(base.course.id, 1000, "2025-11-20T00:00:00.000Z");
      addPurchase(base.course.id, 2000, "2026-02-03T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "all", NOW);

      expect(overview.grouping).toBe("month");
      expect(overview.series).toEqual([
        { date: "2025-11-01", revenue: 1000 },
        { date: "2025-12-01", revenue: 0 },
        { date: "2026-01-01", revenue: 0 },
        { date: "2026-02-01", revenue: 2000 },
        { date: "2026-03-01", revenue: 0 },
        { date: "2026-04-01", revenue: 0 },
        { date: "2026-05-01", revenue: 0 },
        { date: "2026-06-01", revenue: 0 },
      ]);
      expect(overview.revenue.current).toBe(3000);
    });
  });

  describe("new enrollments", () => {
    it("counts enrollments in the period against the previous period", () => {
      addEnrollment(base.course.id, "2026-05-17T00:00:00.000Z"); // first instant of current
      addEnrollment(base.course.id, "2026-06-15T23:59:59.999Z"); // last instant of current
      addEnrollment(base.course.id, "2026-06-16T00:00:00.000Z"); // after the period
      addEnrollment(base.course.id, "2026-05-16T23:59:59.999Z"); // last instant of previous
      addEnrollment(base.course.id, "2026-04-17T00:00:00.000Z"); // first instant of previous
      addEnrollment(base.course.id, "2026-04-16T23:59:59.999Z"); // before both

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.newEnrollments).toEqual({ current: 2, previous: 2 });
    });

    it("counts every enrollment for all time, with no comparison, even before the first sale", () => {
      addEnrollment(base.course.id, "2019-01-01T00:00:00.000Z");
      addPurchase(base.course.id, 1000, "2026-02-01T00:00:00.000Z");
      addEnrollment(base.course.id, "2026-06-15T15:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "all", NOW);

      expect(overview.newEnrollments).toEqual({ current: 2, previous: null });
    });
  });

  describe("active students", () => {
    it("counts each user once whether they watched, completed a lesson, or both", () => {
      const lesson = addLesson(base.course.id);
      const watcher = addStudent();
      const completer = addStudent();
      const both = addStudent();
      addWatchEvent(watcher.id, lesson.id, "2026-06-14T10:00:00.000Z");
      addWatchEvent(watcher.id, lesson.id, "2026-06-13T10:00:00.000Z");
      addLessonCompletion(completer.id, lesson.id, "2026-06-12T10:00:00.000Z");
      addWatchEvent(both.id, lesson.id, "2026-06-11T10:00:00.000Z");
      addLessonCompletion(both.id, lesson.id, "2026-06-11T11:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.activeStudents.current).toBe(3);
    });

    it.each(["7d", "30d", "12m", "all"] as const)(
      "uses the 7 days ending at now, against the 7 before, whatever the period (%s)",
      (period) => {
        const lesson = addLesson(base.course.id);
        // NOW is 2026-06-15T15:30Z: current is [06-08T15:30, NOW), previous [06-01T15:30, 06-08T15:30).
        addWatchEvent(addStudent().id, lesson.id, "2026-06-08T15:30:00.000Z"); // first instant of current
        addWatchEvent(addStudent().id, lesson.id, "2026-06-15T15:29:59.999Z"); // last instant of current
        addWatchEvent(addStudent().id, lesson.id, "2026-06-08T15:29:59.999Z"); // last instant of previous
        addLessonCompletion(addStudent().id, lesson.id, "2026-06-01T15:30:00.000Z"); // first instant of previous
        addLessonCompletion(addStudent().id, lesson.id, "2026-06-01T15:29:59.999Z"); // before both
        addLessonCompletion(addStudent().id, lesson.id, null); // no completion date
        testDb
          .insert(schema.lessonProgress)
          .values({
            userId: addStudent().id,
            lessonId: lesson.id,
            status: schema.LessonProgressStatus.InProgress,
            completedAt: "2026-06-14T00:00:00.000Z",
          })
          .run(); // dated but not marked complete

        const overview = getInstructorOverview(base.instructor.id, period, NOW);

        expect(overview.activeStudents).toEqual({ current: 2, previous: 2 });
      }
    );
  });

  describe("completion (all time)", () => {
    it.each(["7d", "all"] as const)(
      "divides completed enrollments by all enrollments and averages time to complete, ignoring the period (%s)",
      (period) => {
        addEnrollment(base.course.id, "2020-01-01T00:00:00.000Z", "2020-01-03T00:00:00.000Z"); // 2 days
        addEnrollment(base.course.id, "2026-06-01T00:00:00.000Z", "2026-06-05T00:00:00.000Z"); // 4 days
        addEnrollment(base.course.id, "2026-06-10T00:00:00.000Z");
        addEnrollment(base.course.id, "2019-06-10T00:00:00.000Z");

        const overview = getInstructorOverview(base.instructor.id, period, NOW);

        expect(overview.completionRate).toBe(0.5);
        expect(overview.averageTimeToCompleteMs).toBe(3 * 86_400_000);
      }
    );

    it("has no rate and no average when there are no enrollments", () => {
      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.completionRate).toBeNull();
      expect(overview.averageTimeToCompleteMs).toBeNull();
    });

    it("has a 0% rate and no average when nobody has completed", () => {
      addEnrollment(base.course.id, "2026-06-10T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.completionRate).toBe(0);
      expect(overview.averageTimeToCompleteMs).toBeNull();
    });
  });

  describe("course scope", () => {
    it("excludes drafts and other instructors' courses from every card", () => {
      for (const course of [
        addCourse({ status: schema.CourseStatus.Draft }),
        addOtherInstructorsCourse(),
      ]) {
        const lesson = addLesson(course.id);
        const student = addStudent();
        addEnrollment(course.id, "2026-06-10T00:00:00.000Z", "2026-06-11T00:00:00.000Z", student.id);
        addWatchEvent(student.id, lesson.id, "2026-06-14T00:00:00.000Z");
        addLessonCompletion(student.id, lesson.id, "2026-06-14T00:00:00.000Z");
      }
      addEnrollment(base.course.id, "2026-06-10T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.newEnrollments.current).toBe(1);
      expect(overview.activeStudents).toEqual({ current: 0, previous: 0 });
      expect(overview.completionRate).toBe(0);
      expect(overview.averageTimeToCompleteMs).toBeNull();
    });

    it("includes archived courses in every card", () => {
      const archived = addCourse({ status: schema.CourseStatus.Archived });
      const lesson = addLesson(archived.id);
      const student = addStudent();
      addEnrollment(archived.id, "2026-06-10T00:00:00.000Z", "2026-06-11T00:00:00.000Z", student.id);
      addWatchEvent(student.id, lesson.id, "2026-06-14T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.newEnrollments.current).toBe(1);
      expect(overview.activeStudents.current).toBe(1);
      expect(overview.completionRate).toBe(1);
      expect(overview.averageTimeToCompleteMs).toBe(86_400_000);
    });
  });

  describe("empty states", () => {
    it("flags an instructor whose only courses are drafts as having nothing to report", () => {
      testDb
        .update(schema.courses)
        .set({ status: schema.CourseStatus.Draft })
        .run();

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.hasReportableCourses).toBe(false);
    });

    it("counts archived-only instructors as reportable", () => {
      testDb
        .update(schema.courses)
        .set({ status: schema.CourseStatus.Archived })
        .run();

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.hasReportableCourses).toBe(true);
    });

    it.each(["7d", "30d", "90d", "12m"] as const)(
      "returns zeros, not errors, for an instructor with no sales (%s)",
      (period) => {
        const overview = getInstructorOverview(base.instructor.id, period, NOW);

        expect(overview.hasReportableCourses).toBe(true);
        expect(overview.revenue).toEqual({ current: 0, previous: 0 });
        expect(overview.series.length).toBeGreaterThan(0);
        expect(overview.series.every((b) => b.revenue === 0)).toBe(true);
      }
    );

    it("returns a single zero month for all time with no sales", () => {
      const overview = getInstructorOverview(base.instructor.id, "all", NOW);

      expect(overview.revenue).toEqual({ current: 0, previous: null });
      expect(overview.series).toEqual([{ date: "2026-06-01", revenue: 0 }]);
    });

    it("returns zeros for a user with no courses at all", () => {
      const overview = getInstructorOverview(base.user.id, "30d", NOW);

      expect(overview.hasReportableCourses).toBe(false);
      expect(overview.revenue.current).toBe(0);
    });
  });
});

function sumSeries(series: { revenue: number }[]) {
  return series.reduce((total, bucket) => total + bucket.revenue, 0);
}
