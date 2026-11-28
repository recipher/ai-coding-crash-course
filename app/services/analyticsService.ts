import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "~/db";
import { courses, CourseStatus, purchases } from "~/db/schema";
import {
  getBucketStarts,
  getPeriodWindow,
  type DateRange,
  type Period,
  type PeriodWindow,
  type RevenueBucket,
} from "~/lib/analytics-period";

// ─── Analytics Service ───
// Instructor dashboard figures. Only published and archived courses count —
// drafts are excluded completely. Takes `now` explicitly; never reads the clock.

const REPORTED_STATUSES = [CourseStatus.Published, CourseStatus.Archived];

/** Courses whose sales count: the instructor's published and archived ones. */
function reportableCoursesOf(instructorId: number) {
  return and(
    eq(courses.instructorId, instructorId),
    inArray(courses.status, REPORTED_STATUSES)
  );
}

function purchasesBetween(instructorId: number, { start, end }: DateRange) {
  return db
    .select({
      amountPaid: purchases.amountPaid,
      createdAt: purchases.createdAt,
    })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(
      and(
        reportableCoursesOf(instructorId),
        gte(purchases.createdAt, start.toISOString()),
        lt(purchases.createdAt, end.toISOString())
      )
    )
    .all();
}

function sumAmounts(rows: { amountPaid: number }[]) {
  return rows.reduce((total, row) => total + row.amountPaid, 0);
}

/** Every bucket in the window, zero-filled, keyed by its UTC start date. */
function bucketRevenue(
  window: PeriodWindow,
  rows: { amountPaid: number; createdAt: string }[]
): RevenueBucket[] {
  const starts = getBucketStarts(window).map((d) => d.toISOString());
  const totals = starts.map(() => 0);
  for (const row of rows) {
    // Rows are already inside the window, so some bucket always matches.
    let index = starts.length - 1;
    while (index > 0 && starts[index] > row.createdAt) index--;
    totals[index] += row.amountPaid;
  }
  return starts.map((start, i) => ({
    date: start.slice(0, 10),
    revenue: totals[i],
  }));
}

function hasReportableCourses(instructorId: number) {
  const row = db
    .select({ id: courses.id })
    .from(courses)
    .where(reportableCoursesOf(instructorId))
    .get();
  return row !== undefined;
}

function earliestPurchaseDate(instructorId: number): Date | null {
  const row = db
    .select({ first: sql<string | null>`min(${purchases.createdAt})` })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(reportableCoursesOf(instructorId))
    .get();
  return row?.first ? new Date(row.first) : null;
}

export function getInstructorOverview(
  instructorId: number,
  period: Period,
  now: Date
) {
  const window = getPeriodWindow(
    period,
    now,
    period === "all" ? earliestPurchaseDate(instructorId) : null
  );
  const current = purchasesBetween(instructorId, window);
  return {
    hasReportableCourses: hasReportableCourses(instructorId),
    revenue: {
      current: sumAmounts(current),
      previous: window.previous
        ? sumAmounts(purchasesBetween(instructorId, window.previous))
        : null,
    },
    grouping: window.grouping,
    series: bucketRevenue(window, current),
  };
}
