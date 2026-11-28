// ─── Analytics Service ───
// Instructor analytics computed with SQL aggregates over the shared db.
// `now` is always passed in so periods are deterministic; this module never
// reads the clock.

import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "~/db";
import {
  CourseStatus,
  LessonProgressStatus,
  coupons,
  courses,
  enrollments,
  lessonProgress,
  lessons,
  modules,
  purchases,
  quizAttempts,
  quizzes,
  videoWatchEvents,
} from "~/db/schema";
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

/** Purchases of included courses dated within `window`; join `courses` to use it. */
function purchasesWithin(instructorId: number, window: Window) {
  return and(
    includedCourses(instructorId),
    gte(purchases.createdAt, window.start),
    lt(purchases.createdAt, window.end)
  );
}

function revenueBetween(instructorId: number, window: Window) {
  const row = db
    .select({ total: sql<number>`coalesce(sum(${purchases.amountPaid}), 0)` })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(purchasesWithin(instructorId, window))
    .get();
  return row?.total ?? 0;
}

/** Revenue within `window` keyed by course id; courses without sales are absent. */
function revenueByCourse(instructorId: number, window: Window) {
  const rows = db
    .select({ courseId: courses.id, total: sql<number>`sum(${purchases.amountPaid})` })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(purchasesWithin(instructorId, window))
    .groupBy(courses.id)
    .all();
  return new Map(rows.map((row) => [row.courseId, row.total]));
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
    .where(purchasesWithin(instructorId, window))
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

// ─── Enrollments ───

/** Enrollments in included courses dated within `window`; join `courses` to use it. */
function enrollmentsWithin(instructorId: number, window: Window) {
  return and(
    includedCourses(instructorId),
    gte(enrollments.enrolledAt, window.start),
    lt(enrollments.enrolledAt, window.end)
  );
}

function enrollmentsBetween(instructorId: number, window: Window) {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(enrollmentsWithin(instructorId, window))
    .get();
  return row?.count ?? 0;
}

/** Enrollments within `window` keyed by course id; courses with none are absent. */
function enrollmentsByCourse(instructorId: number, window: Window) {
  const rows = db
    .select({ courseId: courses.id, count: sql<number>`count(*)` })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(enrollmentsWithin(instructorId, window))
    .groupBy(courses.id)
    .all();
  return new Map(rows.map((row) => [row.courseId, row.count]));
}

function earliestEnrollment(instructorId: number) {
  const row = db
    .select({ earliest: sql<string | null>`min(${enrollments.enrolledAt})` })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(includedCourses(instructorId))
    .get();
  return row?.earliest ?? null;
}

/**
 * All-time completion across included courses, from enrollment completion
 * timestamps. Rate and average are null when there is nothing to divide by.
 */
function completionStats(instructorId: number) {
  const row = db
    .select({
      total: sql<number>`count(*)`,
      completed: sql<number>`count(${enrollments.completedAt})`,
      averageMs: sql<number | null>`round(avg(
        (julianday(${enrollments.completedAt}) - julianday(${enrollments.enrolledAt})) * ${DAY_MS}
      ))`,
    })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(includedCourses(instructorId))
    .get();
  return {
    completionRate: rateOf(row?.completed ?? 0, row?.total ?? 0),
    averageTimeToCompleteMs: row?.averageMs ?? null,
  };
}

/** Completed ÷ all enrollments, or null when there are no enrollments. */
function rateOf(completed: number, total: number) {
  return total === 0 ? null : completed / total;
}

/** All-time completion rate keyed by course id; courses with no enrollments are absent. */
function completionRateByCourse(instructorId: number) {
  const rows = db
    .select({
      courseId: courses.id,
      total: sql<number>`count(*)`,
      completed: sql<number>`count(${enrollments.completedAt})`,
    })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(includedCourses(instructorId))
    .groupBy(courses.id)
    .all();
  return new Map(rows.map((row) => [row.courseId, rateOf(row.completed, row.total)]));
}

// ─── Active students ───

/**
 * Distinct (course, user) pairs where the user watched a video, or had a lesson
 * marked complete, in one of the instructor's included courses during `window`.
 * The SQL union dedupes users who did both in the same course.
 */
function activePairs(instructorId: number, window: Window) {
  const watched = db
    .select({ courseId: courses.id, userId: videoWatchEvents.userId })
    .from(videoWatchEvents)
    .innerJoin(lessons, eq(videoWatchEvents.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(
      and(
        includedCourses(instructorId),
        gte(videoWatchEvents.createdAt, window.start),
        lt(videoWatchEvents.createdAt, window.end)
      )
    );
  const completed = db
    .select({ courseId: courses.id, userId: lessonProgress.userId })
    .from(lessonProgress)
    .innerJoin(lessons, eq(lessonProgress.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(
      and(
        includedCourses(instructorId),
        eq(lessonProgress.status, LessonProgressStatus.Completed),
        gte(lessonProgress.completedAt, window.start),
        lt(lessonProgress.completedAt, window.end)
      )
    );
  return watched.union(completed).all();
}

/** Distinct active users across all the instructor's included courses. */
function activeStudentsBetween(instructorId: number, window: Window) {
  return new Set(activePairs(instructorId, window).map((pair) => pair.userId)).size;
}

/** Active users keyed by course id; a user active in two courses counts in each. */
function activeStudentsByCourse(instructorId: number, window: Window) {
  const counts = new Map<number, number>();
  for (const { courseId } of activePairs(instructorId, window)) {
    counts.set(courseId, (counts.get(courseId) ?? 0) + 1);
  }
  return counts;
}

/** The 7 days ending at `now` and the 7 before, regardless of the selected period. */
function activeStudentWindows(now: Date): { current: Window; previous: Window } {
  const end = endOf(now);
  const start = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  return {
    current: { start, end },
    previous: {
      start: new Date(new Date(start).getTime() - 7 * DAY_MS).toISOString(),
      end: start,
    },
  };
}

// ─── Per-course rows ───

export interface CourseRow {
  courseId: number;
  title: string;
  status: CourseStatus;
  /** Revenue in cents for the selected period. */
  revenue: number;
  /** Enrollments dated within the selected period. */
  newEnrollments: number;
  /** All time: completed ÷ all enrollments, or null with no enrollments. */
  completionRate: number | null;
  /** Distinct users active in the course during the 7 days ending at `now`. */
  activeStudents: number;
}

/**
 * One row per included course, ordered by title. Each figure uses the same
 * definition and window as the matching overview card.
 */
function courseRows(
  instructorId: number,
  windows: { revenue: Window; enrollments: Window; active: Window }
): CourseRow[] {
  const revenue = revenueByCourse(instructorId, windows.revenue);
  const enrolled = enrollmentsByCourse(instructorId, windows.enrollments);
  const completion = completionRateByCourse(instructorId);
  const active = activeStudentsByCourse(instructorId, windows.active);
  return db
    .select({ courseId: courses.id, title: courses.title, status: courses.status })
    .from(courses)
    .where(includedCourses(instructorId))
    .orderBy(asc(courses.title), asc(courses.id))
    .all()
    .map((course) => ({
      ...course,
      revenue: revenue.get(course.courseId) ?? 0,
      newEnrollments: enrolled.get(course.courseId) ?? 0,
      completionRate: completion.get(course.courseId) ?? null,
      activeStudents: active.get(course.courseId) ?? 0,
    }));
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
  // "All time" for enrollments starts at the earliest enrollment, not purchase,
  // so free-course enrollments that predate any sale still count.
  const enrollmentWindows = resolveWindows(period, now, earliestEnrollment(instructorId));
  const newEnrollments: Metric = {
    value: enrollmentsBetween(instructorId, enrollmentWindows.current),
    previous: enrollmentWindows.previous
      ? enrollmentsBetween(instructorId, enrollmentWindows.previous)
      : null,
  };
  const { completionRate, averageTimeToCompleteMs } = completionStats(instructorId);
  const activeWindows = activeStudentWindows(now);
  const activeStudents: Metric = {
    value: activeStudentsBetween(instructorId, activeWindows.current),
    previous: activeStudentsBetween(instructorId, activeWindows.previous),
  };
  return {
    /** False when the instructor has no published or archived course yet. */
    hasCourses: hasIncludedCourses(instructorId),
    revenue,
    newEnrollments,
    activeStudents,
    /** All time: completed enrollments ÷ all enrollments, or null with none. */
    completionRate,
    /** All time: mean of completedAt − enrolledAt in ms, or null with no completions. */
    averageTimeToCompleteMs,
    revenueSeries: revenueSeries(instructorId, period.grouping, windows.current),
    /** Per-course rows for the course table. */
    courses: courseRows(instructorId, {
      revenue: windows.current,
      enrollments: enrollmentWindows.current,
      active: activeWindows.current,
    }),
  };
}

// ─── Course analytics ───

/** Coupons generated by the course's team purchases, and how many were redeemed. */
function teamSeats(courseId: number) {
  const row = db
    .select({
      sold: sql<number>`count(*)`,
      redeemed: sql<number>`count(${coupons.redeemedByUserId})`,
    })
    .from(coupons)
    .where(eq(coupons.courseId, courseId))
    .get();
  return { sold: row?.sold ?? 0, redeemed: row?.redeemed ?? 0 };
}

function earliestCoursePurchase(courseId: number) {
  const row = db
    .select({ earliest: sql<string | null>`min(${purchases.createdAt})` })
    .from(purchases)
    .where(eq(purchases.courseId, courseId))
    .get();
  return row?.earliest ?? null;
}

export interface CountryRevenue {
  /** Buyer country code, or null when it wasn't recorded. */
  country: string | null;
  revenue: number;
  purchases: number;
}

/** The course's purchases in `window` by buyer country, largest revenue first. */
function countryRevenue(courseId: number, window: Window): CountryRevenue[] {
  const revenue = sql<number>`sum(${purchases.amountPaid})`;
  return db
    .select({
      country: purchases.country,
      revenue,
      purchases: sql<number>`count(*)`,
    })
    .from(purchases)
    .where(
      and(
        eq(purchases.courseId, courseId),
        gte(purchases.createdAt, window.start),
        lt(purchases.createdAt, window.end)
      )
    )
    .groupBy(purchases.country)
    .orderBy(desc(revenue), asc(purchases.country))
    .all();
}

export interface QuizStat {
  quizId: number;
  title: string;
  lessonTitle: string;
  /** Distinct users with at least one attempt. */
  attempted: number;
  /** Distinct users whose best attempt passed. */
  passed: number;
}

/** Each of the course's quizzes in course order, judged on each user's best attempt. */
function quizStats(courseId: number): QuizStat[] {
  // One row per user per quiz: did any of their attempts pass?
  const best = db
    .select({
      quizId: quizAttempts.quizId,
      passed: sql<number>`max(${quizAttempts.passed})`.as("best_passed"),
    })
    .from(quizAttempts)
    .groupBy(quizAttempts.quizId, quizAttempts.userId)
    .as("best");

  return db
    .select({
      quizId: quizzes.id,
      title: quizzes.title,
      lessonTitle: lessons.title,
      attempted: sql<number>`count(${best.quizId})`,
      passed: sql<number>`coalesce(sum(${best.passed}), 0)`,
    })
    .from(quizzes)
    .innerJoin(lessons, eq(quizzes.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .leftJoin(best, eq(best.quizId, quizzes.id))
    .where(eq(modules.courseId, courseId))
    .groupBy(quizzes.id)
    .orderBy(modules.position, lessons.position, quizzes.id)
    .all();
}

function enrolledStudentCount(courseId: number) {
  const row = db
    .select({ count: sql<number>`count(distinct ${enrollments.userId})` })
    .from(enrollments)
    .where(eq(enrollments.courseId, courseId))
    .get();
  return row?.count ?? 0;
}

export interface FunnelModule {
  moduleId: number;
  moduleTitle: string;
  lessons: { lessonId: number; title: string; completed: number }[];
}

/**
 * Every lesson in module/lesson position order, grouped by module, with how
 * many of the course's enrolled students have marked it complete.
 */
function lessonFunnel(courseId: number): FunnelModule[] {
  const rows = db
    .select({
      moduleId: modules.id,
      moduleTitle: modules.title,
      lessonId: lessons.id,
      title: lessons.title,
    })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(eq(modules.courseId, courseId))
    .orderBy(modules.position, lessons.position, lessons.id)
    .all();

  const completions = db
    .select({
      lessonId: lessonProgress.lessonId,
      count: sql<number>`count(distinct ${lessonProgress.userId})`,
    })
    .from(lessonProgress)
    .innerJoin(lessons, eq(lessonProgress.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(
      enrollments,
      and(
        eq(enrollments.userId, lessonProgress.userId),
        eq(enrollments.courseId, modules.courseId)
      )
    )
    .where(
      and(
        eq(modules.courseId, courseId),
        eq(lessonProgress.status, LessonProgressStatus.Completed)
      )
    )
    .groupBy(lessonProgress.lessonId)
    .all();
  const completedBy = new Map(completions.map((c) => [c.lessonId, c.count]));

  const funnel: FunnelModule[] = [];
  for (const row of rows) {
    let group = funnel.at(-1);
    if (group?.moduleId !== row.moduleId) {
      group = { moduleId: row.moduleId, moduleTitle: row.moduleTitle, lessons: [] };
      funnel.push(group);
    }
    group.lessons.push({
      lessonId: row.lessonId,
      title: row.title,
      completed: completedBy.get(row.lessonId) ?? 0,
    });
  }
  return funnel;
}

/**
 * Analytics for one course. Returns null — rejecting the request — when the
 * course doesn't exist, isn't owned by the instructor, or is a draft.
 */
export function getCourseAnalytics(
  instructorId: number,
  courseId: number,
  period: Period,
  now: Date
) {
  const course = db
    .select({ id: courses.id, title: courses.title, status: courses.status })
    .from(courses)
    .where(and(eq(courses.id, courseId), includedCourses(instructorId)))
    .get();
  if (!course) return null;

  const { current } = resolveWindows(period, now, earliestCoursePurchase(courseId));
  const revenueByCountry = countryRevenue(courseId, current);

  return {
    course,
    enrolledStudents: enrolledStudentCount(courseId),
    funnel: lessonFunnel(courseId),
    quizzes: quizStats(courseId),
    /** The course's revenue for the period; equals the sum of `revenueByCountry`. */
    revenue: revenueByCountry.reduce((sum, row) => sum + row.revenue, 0),
    revenueByCountry,
    seats: teamSeats(courseId),
  };
}
