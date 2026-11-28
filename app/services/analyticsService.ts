// ─── Analytics Service ───
// Instructor analytics computed with SQL aggregates over the shared db.
// `now` is always passed in so periods are deterministic; this module never
// reads the clock.

import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "~/db";
import { CourseStatus, courses, purchases } from "~/db/schema";
import type { Grouping, Period } from "~/lib/analytics-period";

export { PERIODS, readPeriod } from "~/lib/analytics-period";
export type { Grouping, Period, PeriodKey } from "~/lib/analytics-period";

// ─── Windows ───

const DAY_MS = 86_400_000;

interface Window {
  /** Inclusive ISO timestamp. */
  start: string;
  /** Exclusive ISO timestamp. */
  end: string;
}

function startOfUtcDay(date: Date) {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
}

function startOfUtcMonth(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function addUtcDays(date: Date, days: number) {
  return new Date(date.getTime() + days * DAY_MS);
}

function addUtcMonths(date: Date, months: number) {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, date.getUTCDate())
  );
}

/** Exclusive upper bound that still includes a record stamped exactly at `now`. */
function endOf(now: Date) {
  return new Date(now.getTime() + 1).toISOString();
}

interface PeriodWindows {
  current: Window;
  /** The equally long window immediately before `current`; null for "all time". */
  previous: Window | null;
}

/**
 * Resolves a period against `now`. Bounded periods cover whole UTC days (whole
 * months for 12m) ending with the one containing `now`. "All time" starts at the
 * month of `earliest` — the earliest relevant record — or the current month.
 */
function resolveWindows(
  period: Period,
  now: Date,
  earliest: string | null
): PeriodWindows {
  const end = endOf(now);
  const today = startOfUtcDay(now);
  const thisMonth = startOfUtcMonth(now);

  const days = (count: number): PeriodWindows => {
    const start = addUtcDays(today, -(count - 1));
    return {
      current: { start: start.toISOString(), end },
      previous: {
        start: addUtcDays(start, -count).toISOString(),
        end: start.toISOString(),
      },
    };
  };

  switch (period.key) {
    case "7d":
      return days(7);
    case "30d":
      return days(30);
    case "90d":
      return days(90);
    case "12m": {
      const start = addUtcMonths(thisMonth, -11);
      return {
        current: { start: start.toISOString(), end },
        previous: {
          start: addUtcMonths(start, -12).toISOString(),
          end: start.toISOString(),
        },
      };
    }
    case "all": {
      const first = earliest ? startOfUtcMonth(new Date(earliest)) : thisMonth;
      return { current: { start: first.toISOString(), end }, previous: null };
    }
  }
}

// ─── Included courses ───

const INCLUDED_STATUSES = [CourseStatus.Published, CourseStatus.Archived];

/** Published and archived courses owned by the instructor. Drafts never count. */
function includedCourses(instructorId: number) {
  return and(
    eq(courses.instructorId, instructorId),
    inArray(courses.status, INCLUDED_STATUSES)
  );
}

function hasIncludedCourses(instructorId: number) {
  const row = db
    .select({ id: courses.id })
    .from(courses)
    .where(includedCourses(instructorId))
    .limit(1)
    .get();
  return row !== undefined;
}

function revenueBetween(instructorId: number, window: Window) {
  const row = db
    .select({ total: sql<number>`coalesce(sum(${purchases.amountPaid}), 0)` })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(
      and(
        includedCourses(instructorId),
        gte(purchases.createdAt, window.start),
        lt(purchases.createdAt, window.end)
      )
    )
    .get();
  return row?.total ?? 0;
}

export interface SeriesBucket {
  /** UTC date (YYYY-MM-DD) the bucket starts on. */
  start: string;
  revenue: number;
}

/** Bucket start dates covering `window`, stepping by the period's grouping. */
function bucketStarts(grouping: Grouping, window: Window): Date[] {
  const starts: Date[] = [];
  const end = new Date(window.end);
  let cursor = new Date(window.start);
  while (cursor < end) {
    starts.push(cursor);
    cursor =
      grouping === "day"
        ? addUtcDays(cursor, 1)
        : grouping === "week"
          ? addUtcDays(cursor, 7)
          : addUtcMonths(cursor, 1);
  }
  return starts;
}

/**
 * Revenue per bucket over `window`, with empty buckets zero-filled. Revenue is
 * summed per UTC day in SQL, then rolled up into the grouping's buckets.
 */
function revenueSeries(
  instructorId: number,
  grouping: Grouping,
  window: Window
): SeriesBucket[] {
  const day = sql<string>`substr(${purchases.createdAt}, 1, 10)`;
  const daily = db
    .select({ day, total: sql<number>`sum(${purchases.amountPaid})` })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(
      and(
        includedCourses(instructorId),
        gte(purchases.createdAt, window.start),
        lt(purchases.createdAt, window.end)
      )
    )
    .groupBy(day)
    .all();

  const buckets = bucketStarts(grouping, window).map((start) => ({
    start: start.toISOString().slice(0, 10),
    revenue: 0,
  }));
  for (const { day, total } of daily) {
    // Buckets are ascending, so the last one starting on or before `day` holds it.
    let i = buckets.length - 1;
    while (i >= 0 && buckets[i].start > day) i--;
    if (i >= 0) buckets[i].revenue += total;
  }
  return buckets;
}

function earliestPurchase(instructorId: number) {
  const row = db
    .select({ earliest: sql<string | null>`min(${purchases.createdAt})` })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(includedCourses(instructorId))
    .get();
  return row?.earliest ?? null;
}

// ─── Overview ───

export interface Metric {
  value: number;
  /** The previous period's value, or null for "all time". */
  previous: number | null;
}

export function getInstructorOverview(
  instructorId: number,
  period: Period,
  now: Date
) {
  const windows = resolveWindows(period, now, earliestPurchase(instructorId));
  const revenue: Metric = {
    value: revenueBetween(instructorId, windows.current),
    previous: windows.previous ? revenueBetween(instructorId, windows.previous) : null,
  };
  return {
    /** False when the instructor has no published or archived course yet. */
    hasCourses: hasIncludedCourses(instructorId),
    revenue,
    revenueSeries: revenueSeries(instructorId, period.grouping, windows.current),
  };
}
