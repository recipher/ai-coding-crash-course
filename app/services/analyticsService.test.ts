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
