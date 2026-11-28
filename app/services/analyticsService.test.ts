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
import { getInstructorOverview, readPeriod } from "./analyticsService";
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
    it("sums purchases dated within the period, from the start of the first UTC day to now", () => {
      insertPurchase(base.course.id, 1000, "2026-10-30T00:00:00.000Z"); // first day of 30d
      insertPurchase(base.course.id, 2500, "2026-11-28T11:59:00.000Z");
      insertPurchase(base.course.id, 9999, "2026-10-29T23:59:59.999Z"); // day before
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
      insertPurchase(base.course.id, 400, "2026-10-29T23:59:59.999Z"); // previous, last instant
      insertPurchase(base.course.id, 300, "2026-09-30T00:00:00.000Z"); // previous, first instant
      insertPurchase(base.course.id, 9000, "2026-09-29T23:59:59.999Z"); // before previous

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);

      expect(overview.revenue).toEqual({ value: 1000, previous: 700 });
    });

    it("uses the preceding 7 days for 7d", () => {
      insertPurchase(base.course.id, 100, "2026-11-22T00:00:00.000Z"); // current first day
      insertPurchase(base.course.id, 200, "2026-11-15T00:00:00.000Z"); // previous first day
      insertPurchase(base.course.id, 900, "2026-11-14T23:59:59.999Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("7d"), NOW);

      expect(overview.revenue).toEqual({ value: 100, previous: 200 });
    });

    it("uses the preceding 12 calendar months for 12m", () => {
      insertPurchase(base.course.id, 100, "2025-12-01T00:00:00.000Z"); // current first month
      insertPurchase(base.course.id, 200, "2024-12-01T00:00:00.000Z"); // previous first month
      insertPurchase(base.course.id, 300, "2025-11-30T23:59:59.999Z"); // previous last month
      insertPurchase(base.course.id, 900, "2024-11-30T23:59:59.999Z");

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
    it("has one zero-filled bucket per day for 7d", () => {
      insertPurchase(base.course.id, 100, "2026-11-22T00:00:00.000Z");
      insertPurchase(base.course.id, 250, "2026-11-25T18:00:00.000Z");
      insertPurchase(base.course.id, 50, "2026-11-25T19:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("7d"), NOW);

      expect(overview.revenueSeries).toEqual([
        { start: "2026-11-22", revenue: 100 },
        { start: "2026-11-23", revenue: 0 },
        { start: "2026-11-24", revenue: 0 },
        { start: "2026-11-25", revenue: 300 },
        { start: "2026-11-26", revenue: 0 },
        { start: "2026-11-27", revenue: 0 },
        { start: "2026-11-28", revenue: 0 },
      ]);
    });

    it("has 30 daily buckets for 30d, totalling the revenue figure", () => {
      insertPurchase(base.course.id, 100, "2026-10-30T05:00:00.000Z");
      insertPurchase(base.course.id, 700, "2026-11-28T05:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("30d"), NOW);
      const series = overview.revenueSeries;

      expect(series).toHaveLength(30);
      expect(series[0]).toEqual({ start: "2026-10-30", revenue: 100 });
      expect(series[29]).toEqual({ start: "2026-11-28", revenue: 700 });
      expect(series.reduce((sum, b) => sum + b.revenue, 0)).toBe(overview.revenue.value);
    });

    it("has 13 weekly buckets for 90d, starting on the period's first day", () => {
      insertPurchase(base.course.id, 100, "2026-08-31T00:00:00.000Z"); // week 1
      insertPurchase(base.course.id, 200, "2026-09-06T23:59:59.999Z"); // week 1
      insertPurchase(base.course.id, 400, "2026-09-07T00:00:00.000Z"); // week 2
      insertPurchase(base.course.id, 800, "2026-11-28T10:00:00.000Z"); // week 13

      const overview = getInstructorOverview(base.instructor.id, readPeriod("90d"), NOW);
      const series = overview.revenueSeries;

      expect(series).toHaveLength(13);
      expect(series[0]).toEqual({ start: "2026-08-31", revenue: 300 });
      expect(series[1]).toEqual({ start: "2026-09-07", revenue: 400 });
      expect(series[2]).toEqual({ start: "2026-09-14", revenue: 0 });
      expect(series[12]).toEqual({ start: "2026-11-23", revenue: 800 });
      expect(overview.revenue.value).toBe(1500);
    });

    it("has 12 monthly buckets for 12m", () => {
      insertPurchase(base.course.id, 100, "2025-12-31T23:59:59.999Z");
      insertPurchase(base.course.id, 200, "2026-11-01T00:00:00.000Z");

      const overview = getInstructorOverview(base.instructor.id, readPeriod("12m"), NOW);
      const series = overview.revenueSeries;

      expect(series).toHaveLength(12);
      expect(series[0]).toEqual({ start: "2025-12-01", revenue: 100 });
      expect(series[1]).toEqual({ start: "2026-01-01", revenue: 0 });
      expect(series[11]).toEqual({ start: "2026-11-01", revenue: 200 });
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

  describe("getInstructorOverview with no data", () => {
    it("reports no included courses, and zeros, for an instructor with only drafts", () => {
      const newcomer = insertInstructor("new@example.com");
      insertCourse(newcomer.id, schema.CourseStatus.Draft);

      const overview = getInstructorOverview(newcomer.id, readPeriod("7d"), NOW);

      expect(overview.hasCourses).toBe(false);
      expect(overview.revenue).toEqual({ value: 0, previous: 0 });
      expect(overview.revenueSeries).toHaveLength(7);
      expect(overview.revenueSeries.every((b) => b.revenue === 0)).toBe(true);
    });

    it("reports courses but zero revenue for an instructor with no sales", () => {
      const overview = getInstructorOverview(base.instructor.id, readPeriod("all"), NOW);

      expect(overview.hasCourses).toBe(true);
      expect(overview.revenue).toEqual({ value: 0, previous: null });
      expect(overview.revenueSeries).toEqual([{ start: "2026-11-01", revenue: 0 }]);
    });
  });
});
