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

  describe("per-course rows", () => {
    it("lists each published and archived course, leaving out drafts and other instructors' courses", () => {
      const archived = addCourse({ title: "Archived Course", status: schema.CourseStatus.Archived });
      addCourse({ title: "Draft Course", status: schema.CourseStatus.Draft });
      addOtherInstructorsCourse();

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.courses.map((c) => [c.id, c.title])).toEqual([
        [archived.id, "Archived Course"],
        [base.course.id, "Test Course"],
      ]);
    });

    it("gives each course its own revenue for the period, and $0 for a free course", () => {
      addCourse({ title: "Free Course", price: 0 });
      const other = addCourse({ title: "Other Course" });
      // 30d from NOW is [2026-05-17T00:00Z, 2026-06-16T00:00Z).
      addPurchase(base.course.id, 5000, "2026-05-17T00:00:00.000Z");
      addPurchase(base.course.id, 2500, "2026-06-15T23:59:59.999Z");
      addPurchase(base.course.id, 9999, "2026-05-16T23:59:59.999Z"); // before the period
      addPurchase(other.id, 1000, "2026-06-01T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(
        overview.courses.map((c) => [c.title, c.revenue])
      ).toEqual([
        ["Free Course", 0],
        ["Other Course", 1000],
        ["Test Course", 7500],
      ]);
    });

    it("gives each course its own new enrollments for the period", () => {
      const other = addCourse({ title: "Other Course" });
      addEnrollment(base.course.id, "2026-05-17T00:00:00.000Z");
      addEnrollment(base.course.id, "2026-06-15T23:59:59.999Z");
      addEnrollment(base.course.id, "2026-05-16T23:59:59.999Z"); // before the period
      addEnrollment(other.id, "2026-06-01T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.courses.map((c) => [c.title, c.newEnrollments])).toEqual([
        ["Other Course", 1],
        ["Test Course", 2],
      ]);
    });

    it("counts every enrollment for all time, even before the first sale", () => {
      addPurchase(base.course.id, 5000, "2026-01-10T00:00:00.000Z");
      addEnrollment(base.course.id, "2020-01-01T00:00:00.000Z");
      addEnrollment(base.course.id, "2026-06-01T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "all", NOW);

      expect(overview.courses[0].newEnrollments).toBe(2);
    });

    it("gives each course its all-time completion rate, and none for a course with no enrollments", () => {
      addCourse({ title: "Empty Course" });
      const other = addCourse({ title: "Other Course" });
      addEnrollment(base.course.id, "2020-01-01T00:00:00.000Z", "2020-01-03T00:00:00.000Z");
      addEnrollment(base.course.id, "2026-06-10T00:00:00.000Z");
      addEnrollment(base.course.id, "2026-06-11T00:00:00.000Z");
      addEnrollment(base.course.id, "2026-06-12T00:00:00.000Z", "2026-06-13T00:00:00.000Z");
      addEnrollment(other.id, "2026-06-10T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, "7d", NOW);

      expect(overview.courses.map((c) => [c.title, c.completionRate])).toEqual([
        ["Empty Course", null],
        ["Other Course", 0],
        ["Test Course", 0.5],
      ]);
    });

    it("gives each course its active students in the last 7 days, whatever the period", () => {
      const other = addCourse({ title: "Other Course" });
      const lesson = addLesson(base.course.id);
      const otherLesson = addLesson(other.id);
      const both = addStudent();
      addWatchEvent(both.id, lesson.id, "2026-06-14T10:00:00.000Z");
      addLessonCompletion(both.id, lesson.id, "2026-06-14T11:00:00.000Z");
      addWatchEvent(both.id, otherLesson.id, "2026-06-14T12:00:00.000Z");
      addLessonCompletion(addStudent().id, lesson.id, "2026-06-08T15:30:00.000Z"); // first instant
      addWatchEvent(addStudent().id, lesson.id, "2026-06-08T15:29:59.999Z"); // just before

      const overview = getInstructorOverview(base.instructor.id, "12m", NOW);

      expect(overview.courses.map((c) => [c.title, c.activeStudents])).toEqual([
        ["Other Course", 1],
        ["Test Course", 2],
      ]);
    });

    it("reports every figure for archived and free courses", () => {
      for (const course of [
        addCourse({ title: "Archived Course", status: schema.CourseStatus.Archived }),
        addCourse({ title: "Free Course", price: 0 }),
      ]) {
        const lesson = addLesson(course.id);
        const student = addStudent();
        addEnrollment(course.id, "2026-06-10T00:00:00.000Z", "2026-06-11T00:00:00.000Z", student.id);
        addEnrollment(course.id, "2026-06-12T00:00:00.000Z");
        addWatchEvent(student.id, lesson.id, "2026-06-14T00:00:00.000Z");
      }

      const overview = getInstructorOverview(base.instructor.id, "30d", NOW);

      expect(overview.courses.slice(0, 2)).toEqual([
        expect.objectContaining({ title: "Archived Course", revenue: 0, newEnrollments: 2, completionRate: 0.5, activeStudents: 1 }),
        expect.objectContaining({ title: "Free Course", revenue: 0, newEnrollments: 2, completionRate: 0.5, activeStudents: 1 }),
      ]);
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

// ─── Course Analytics ───
// Imported here rather than at the top so this block stays self-contained;
// ES imports are hoisted, so it still loads after the `~/db` mock.
import { getCourseAnalytics } from "./analyticsService";
import type { Period } from "~/lib/analytics-period";

describe("getCourseAnalytics", () => {
  let emailCounter = 0;

  function addUser(role = schema.UserRole.Student) {
    emailCounter += 1;
    return testDb
      .insert(schema.users)
      .values({
        name: `User ${emailCounter}`,
        email: `analytics-user-${emailCounter}@example.com`,
        role,
      })
      .returning()
      .get();
  }

  function analyticsFor(courseId: number, period: Period = "30d") {
    const result = getCourseAnalytics(base.instructor.id, courseId, period, NOW);
    if (!result) throw new Error("expected analytics for an owned course");
    return result;
  }

  function addModule(courseId: number, title: string, position: number) {
    return testDb
      .insert(schema.modules)
      .values({ courseId, title, position })
      .returning()
      .get();
  }

  function addLesson(moduleId: number, title: string, position: number) {
    return testDb
      .insert(schema.lessons)
      .values({ moduleId, title, position })
      .returning()
      .get();
  }

  function enroll(userId: number, courseId: number) {
    testDb.insert(schema.enrollments).values({ userId, courseId }).run();
  }

  function setProgress(
    userId: number,
    lessonId: number,
    status = schema.LessonProgressStatus.Completed
  ) {
    testDb
      .insert(schema.lessonProgress)
      .values({ userId, lessonId, status })
      .run();
  }

  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  describe("lesson funnel", () => {
    it("orders lessons by module then lesson position, grouped by module", () => {
      const second = addModule(base.course.id, "Second module", 2);
      const first = addModule(base.course.id, "First module", 1);
      addLesson(second.id, "2b", 2);
      addLesson(first.id, "1b", 2);
      addLesson(second.id, "2a", 1);
      addLesson(first.id, "1a", 1);

      const { funnel } = analyticsFor(base.course.id);

      expect(
        funnel.modules.map((m) => [m.title, m.lessons.map((l) => l.title)])
      ).toEqual([
        ["First module", ["1a", "1b"]],
        ["Second module", ["2a", "2b"]],
      ]);
    });

    it("counts completions among enrolled students only", () => {
      const mod = addModule(base.course.id, "Module", 1);
      const intro = addLesson(mod.id, "Intro", 1);
      const outro = addLesson(mod.id, "Outro", 2);
      const students = [addUser(), addUser(), addUser(), addUser()];
      for (const s of students) enroll(s.id, base.course.id);
      setProgress(students[0].id, intro.id);
      setProgress(students[1].id, intro.id);
      setProgress(students[2].id, intro.id);
      setProgress(students[0].id, outro.id);
      setProgress(
        students[1].id,
        outro.id,
        schema.LessonProgressStatus.InProgress
      );
      // Completed the lesson but isn't enrolled, so doesn't count.
      setProgress(base.user.id, outro.id);

      const { funnel } = analyticsFor(base.course.id);

      expect(funnel.enrolledCount).toBe(4);
      expect(
        funnel.modules[0].lessons.map((l) => [
          l.title,
          l.completedCount,
          l.completionRate,
        ])
      ).toEqual([
        ["Intro", 3, 0.75],
        ["Outro", 1, 0.25],
      ]);
    });

    it("doesn't count unredeemed team seats as enrolled students", () => {
      const mod = addModule(base.course.id, "Module", 1);
      addLesson(mod.id, "Intro", 1);
      createTeamPurchase(base.user.id, base.course.id, 15000, "US", 5);

      const { funnel } = analyticsFor(base.course.id);

      expect(funnel.enrolledCount).toBe(0);
      expect(funnel.modules[0].lessons[0].completionRate).toBeNull();
    });
  });

  describe("quiz pass rates", () => {
    function addQuiz(lessonId: number, title: string) {
      return testDb
        .insert(schema.quizzes)
        .values({ lessonId, title, passingScore: 0.7 })
        .returning()
        .get();
    }

    function addAttempt(
      userId: number,
      quizId: number,
      score: number,
      attemptedAt: string
    ) {
      testDb
        .insert(schema.quizAttempts)
        .values({ userId, quizId, score, passed: score >= 0.7, attemptedAt })
        .run();
    }

    it("uses each student's best attempt, so a fail then a pass counts once as a pass", () => {
      const mod = addModule(base.course.id, "Module", 1);
      const quiz = addQuiz(addLesson(mod.id, "Lesson", 1).id, "Quiz");
      const [retrier, failer, passer] = [addUser(), addUser(), addUser()];
      for (const s of [retrier, failer, passer]) enroll(s.id, base.course.id);
      addAttempt(retrier.id, quiz.id, 0.4, "2026-06-01T09:00:00.000Z");
      addAttempt(retrier.id, quiz.id, 0.9, "2026-06-02T09:00:00.000Z");
      addAttempt(failer.id, quiz.id, 0.5, "2026-06-01T09:00:00.000Z");
      addAttempt(failer.id, quiz.id, 0.6, "2026-06-02T09:00:00.000Z");
      addAttempt(passer.id, quiz.id, 1, "2026-06-01T09:00:00.000Z");

      const [result] = analyticsFor(base.course.id).quizzes;

      expect(result).toMatchObject({
        title: "Quiz",
        attemptedCount: 3,
        passedCount: 2,
      });
      expect(result.passRate).toBeCloseTo(2 / 3);
    });

    it("lists only the course's quizzes, in course order", () => {
      const second = addModule(base.course.id, "Second", 2);
      const first = addModule(base.course.id, "First", 1);
      addQuiz(addLesson(second.id, "Lesson 2a", 1).id, "Quiz C");
      addQuiz(addLesson(first.id, "Lesson 1b", 2).id, "Quiz B");
      addQuiz(addLesson(first.id, "Lesson 1a", 1).id, "Quiz A");
      const otherCourse = addCourse();
      const otherModule = addModule(otherCourse.id, "Elsewhere", 1);
      addQuiz(addLesson(otherModule.id, "Other lesson", 1).id, "Other quiz");

      const { quizzes } = analyticsFor(base.course.id);

      expect(quizzes.map((q) => q.title)).toEqual([
        "Quiz A",
        "Quiz B",
        "Quiz C",
      ]);
    });

    it("reports a quiz with no attempts as not yet attempted rather than 0%", () => {
      const mod = addModule(base.course.id, "Module", 1);
      addQuiz(addLesson(mod.id, "Lesson", 1).id, "Quiz");

      const [result] = analyticsFor(base.course.id).quizzes;

      expect(result).toMatchObject({
        attemptedCount: 0,
        passedCount: 0,
        passRate: null,
      });
    });

    it("ignores attempts by people who aren't enrolled", () => {
      const mod = addModule(base.course.id, "Module", 1);
      const quiz = addQuiz(addLesson(mod.id, "Lesson", 1).id, "Quiz");
      addAttempt(base.instructor.id, quiz.id, 1, "2026-06-01T09:00:00.000Z");

      const [result] = analyticsFor(base.course.id).quizzes;

      expect(result.attemptedCount).toBe(0);
    });
  });

  describe("revenue by country", () => {
    function addSale(
      courseId: number,
      amountPaid: number,
      country: string | null,
      createdAt: string
    ) {
      testDb
        .insert(schema.purchases)
        .values({ userId: base.user.id, courseId, amountPaid, country, createdAt })
        .run();
    }

    // With NOW on 15 June, "7d" covers [9 June 00:00, 16 June 00:00) UTC.
    it("groups the period's purchases by buyer country, respecting the window edges", () => {
      addSale(base.course.id, 1000, "US", "2026-06-08T23:59:59.999Z"); // before
      addSale(base.course.id, 2000, "US", "2026-06-09T00:00:00.000Z"); // first instant
      addSale(base.course.id, 3000, "GB", "2026-06-12T10:00:00.000Z");
      addSale(base.course.id, 4000, "US", "2026-06-15T23:59:59.999Z"); // last instant
      addSale(base.course.id, 5000, "GB", "2026-06-16T00:00:00.000Z"); // after
      addSale(base.course.id, 500, null, "2026-06-10T10:00:00.000Z");

      const { revenue } = analyticsFor(base.course.id, "7d");

      expect(revenue.byCountry).toEqual([
        { country: "US", revenue: 6000, purchaseCount: 2 },
        { country: "GB", revenue: 3000, purchaseCount: 1 },
        { country: null, revenue: 500, purchaseCount: 1 },
      ]);
      expect(revenue.total).toBe(9500);
    });

    it("totals the course's revenue for the period, excluding other courses", () => {
      // Same instructor, also published: its sales are not this course's.
      const sibling = addCourse();
      addSale(base.course.id, 2500, "US", "2026-06-01T10:00:00.000Z");
      addSale(base.course.id, 1500, "DE", "2026-05-20T10:00:00.000Z");
      addSale(base.course.id, 7000, "DE", "2026-04-20T10:00:00.000Z"); // before
      addSale(sibling.id, 9000, "US", "2026-06-01T10:00:00.000Z");

      const { revenue } = analyticsFor(base.course.id, "30d");

      expect(revenue.total).toBe(4000);
    });

    it("counts a team purchase once at its full amount", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-06-10T09:00:00.000Z"));
      createTeamPurchase(base.user.id, base.course.id, 15000, "FR", 3);
      vi.useRealTimers();

      const { revenue } = analyticsFor(base.course.id, "7d");

      expect(revenue.byCountry).toEqual([
        { country: "FR", revenue: 15000, purchaseCount: 1 },
      ]);
    });

    it("covers every sale for all time", () => {
      addSale(base.course.id, 1000, "US", "2024-01-05T10:00:00.000Z");
      addSale(base.course.id, 2000, "US", "2026-06-15T10:00:00.000Z");

      expect(analyticsFor(base.course.id, "all").revenue.total).toBe(3000);
    });

    it("is empty when there are no sales in the period", () => {
      addSale(base.course.id, 1000, "US", "2026-01-05T10:00:00.000Z");

      const { revenue } = analyticsFor(base.course.id, "7d");

      expect(revenue).toEqual({ total: 0, byCountry: [] });
    });
  });

  describe("team seats", () => {
    it("counts the course's team-purchase coupons and how many were redeemed", () => {
      const buyer = addUser();
      const { coupons } = createTeamPurchase(
        buyer.id,
        base.course.id,
        15000,
        "US",
        3
      );
      createTeamPurchase(base.user.id, base.course.id, 10000, "US", 2);
      const otherCourse = addCourse();
      createTeamPurchase(buyer.id, otherCourse.id, 50000, "US", 10);
      redeemCoupon(coupons[0].code, addUser().id, "US");
      redeemCoupon(coupons[1].code, addUser().id, "US");

      expect(analyticsFor(base.course.id).seats).toEqual({
        sold: 5,
        redeemed: 2,
      });
    });

    it("is zero when there are no team purchases", () => {
      expect(analyticsFor(base.course.id).seats).toEqual({
        sold: 0,
        redeemed: 0,
      });
    });
  });

  describe("access", () => {
    it("returns null for a course the instructor doesn't own", () => {
      const other = addUser(schema.UserRole.Instructor);

      expect(
        getCourseAnalytics(other.id, base.course.id, "30d", NOW)
      ).toBeNull();
    });

    it("returns null for a draft course, even to its owner", () => {
      const draft = addCourse({ status: schema.CourseStatus.Draft });

      expect(
        getCourseAnalytics(base.instructor.id, draft.id, "30d", NOW)
      ).toBeNull();
    });

    it("returns null for a course that doesn't exist", () => {
      expect(
        getCourseAnalytics(base.instructor.id, 99_999, "30d", NOW)
      ).toBeNull();
    });

    it("reports on the owner's published and archived courses", () => {
      const archived = addCourse({ status: schema.CourseStatus.Archived });

      expect(analyticsFor(base.course.id).course.id).toBe(base.course.id);
      expect(analyticsFor(archived.id).course.id).toBe(archived.id);
    });
  });
});
