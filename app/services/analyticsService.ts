// ─── Analytics Service ───
// Instructor analytics computed with SQL aggregates over the shared db.
// `now` is always passed in so periods are deterministic; this module never
// reads the clock.

import { and, asc, desc, eq, gte, inArray, lt, sql, type Column, type SQL } from "drizzle-orm";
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
import { readPeriod, type Grouping, type Period, type Span } from "~/lib/analytics-period";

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

/** Moves by whole calendar months, keeping the day of month and time of day. */
function addUtcMonths(date: Date, months: number) {
  const moved = new Date(date);
  moved.setUTCMonth(moved.getUTCMonth() + months);
  return moved;
}

/** `date` moved back by `span`: N × 24 hours, or N calendar months. */
function before(date: Date, span: Span) {
  return span.unit === "day"
    ? addUtcDays(date, -span.count)
    : addUtcMonths(date, -span.count);
}

/** Exclusive upper bound that still includes a record stamped exactly at `now`. */
function endOf(now: Date) {
  return new Date(now.getTime() + 1).toISOString();
}

/** Records dated within `window`. */
function within(column: Column, window: Window) {
  return and(gte(column, window.start), lt(column, window.end));
}

interface PeriodWindows {
  current: Window;
  /** The equally long window ending where `current` starts; null for "all time". */
  previous: Window | null;
}

/** The `span` ending at `now`, and the equally long span before it. */
function rollingWindows(span: Span, now: Date): { current: Window; previous: Window } {
  const start = before(now, span);
  return {
    current: { start: start.toISOString(), end: endOf(now) },
    previous: { start: before(start, span).toISOString(), end: start.toISOString() },
  };
}

/**
 * Resolves a period against `now`. Bounded periods are rolling windows ending at
 * `now`. "All time" starts at the month of `earliest` — the earliest relevant
 * record — or the current month.
 */
function resolveWindows(period: Period, now: Date, earliest: string | null): PeriodWindows {
  if (period.span) return rollingWindows(period.span, now);
  const first = startOfUtcMonth(earliest ? new Date(earliest) : now);
  return { current: { start: first.toISOString(), end: endOf(now) }, previous: null };
}

// ─── Metrics ───

export interface Metric {
  value: number;
  /** The previous period's value, or null for "all time". */
  previous: number | null;
}

/** Measures the current window, and the previous one when there is one. */
function metric(windows: PeriodWindows, measure: (window: Window) => number): Metric {
  return {
    value: measure(windows.current),
    previous: windows.previous ? measure(windows.previous) : null,
  };
}

function sumOf(values: Iterable<number>) {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

/** Completed ÷ total, or null when there is nothing to divide by. */
function rateOf(completed: number, total: number) {
  return total === 0 ? null : completed / total;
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

// ─── Dated records ───
// Purchases and enrollments are both course records with a date; the queries
// below work on either.

const PURCHASES = { table: purchases, courseId: purchases.courseId, date: purchases.createdAt };
const ENROLLMENTS = {
  table: enrollments,
  courseId: enrollments.courseId,
  date: enrollments.enrolledAt,
};
type DatedRecords = typeof PURCHASES | typeof ENROLLMENTS;

/** The earliest date among records matching `where`, which can filter on `courses`. */
function earliestOf(records: DatedRecords, where: SQL | undefined) {
  const row = db
    .select({ earliest: sql<string | null>`min(${records.date})` })
    .from(records.table)
    .innerJoin(courses, eq(records.courseId, courses.id))
    .where(where)
    .get();
  return row?.earliest ?? null;
}

/** `aggregate` over the instructor's included-course records in `window`, keyed by course id. */
function totalsByCourse(
  records: DatedRecords,
  aggregate: SQL<number>,
  instructorId: number,
  window: Window
) {
  const rows = db
    .select({ courseId: courses.id, total: aggregate })
    .from(records.table)
    .innerJoin(courses, eq(records.courseId, courses.id))
    .where(and(includedCourses(instructorId), within(records.date, window)))
    .groupBy(courses.id)
    .all();
  return new Map(rows.map((row) => [row.courseId, row.total]));
}

// ─── Revenue ───

/** Revenue within `window` keyed by course id; courses without sales are absent. */
function revenueByCourse(instructorId: number, window: Window) {
  return totalsByCourse(PURCHASES, sql<number>`sum(${purchases.amountPaid})`, instructorId, window);
}

function revenueBetween(instructorId: number, window: Window) {
  return sumOf(revenueByCourse(instructorId, window).values());
}

export interface SeriesBucket {
  /** UTC date (YYYY-MM-DD) the bucket starts on. */
  start: string;
  revenue: number;
}

/**
 * Bucket start dates covering `window`, stepping by the period's grouping. The
 * first bucket starts on the UTC day (or month) containing the window's start,
 * so the first and last buckets can be partial.
 */
function bucketStarts(grouping: Grouping, window: Window): Date[] {
  const starts: Date[] = [];
  const end = new Date(window.end);
  const start = new Date(window.start);
  let cursor = grouping === "month" ? startOfUtcMonth(start) : startOfUtcDay(start);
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
    .where(and(includedCourses(instructorId), within(purchases.createdAt, window)))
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

// ─── Enrollments ───

/** Enrollments within `window` keyed by course id; courses with none are absent. */
function enrollmentsByCourse(instructorId: number, window: Window) {
  return totalsByCourse(ENROLLMENTS, sql<number>`count(*)`, instructorId, window);
}

function enrollmentsBetween(instructorId: number, window: Window) {
  return sumOf(enrollmentsByCourse(instructorId, window).values());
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

/** Active students always cover the 7 days ending at `now`, whatever the period. */
const ACTIVE_STUDENTS_SPAN = readPeriod("7d").span!;

/**
 * Distinct (course, user) pairs where the user watched a video, or had a lesson
 * marked complete, in one of the instructor's included courses during `window`.
 * The SQL union dedupes users who did both in the same course.
 */
function activePairs(instructorId: number, window: Window) {
  const includedLessons = db
    .select({ lessonId: lessons.id, courseId: modules.courseId })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(includedCourses(instructorId))
    .as("included_lessons");

  const watched = db
    .select({ courseId: includedLessons.courseId, userId: videoWatchEvents.userId })
    .from(videoWatchEvents)
    .innerJoin(includedLessons, eq(videoWatchEvents.lessonId, includedLessons.lessonId))
    .where(within(videoWatchEvents.createdAt, window));
  const completed = db
    .select({ courseId: includedLessons.courseId, userId: lessonProgress.userId })
    .from(lessonProgress)
    .innerJoin(includedLessons, eq(lessonProgress.lessonId, includedLessons.lessonId))
    .where(
      and(
        eq(lessonProgress.status, LessonProgressStatus.Completed),
        within(lessonProgress.completedAt, window)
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

export function getInstructorOverview(
  instructorId: number,
  period: Period,
  now: Date
) {
  const included = includedCourses(instructorId);
  const revenueWindows = resolveWindows(period, now, earliestOf(PURCHASES, included));
  // "All time" for enrollments starts at the earliest enrollment, not purchase,
  // so free-course enrollments that predate any sale still count.
  const enrollmentWindows = resolveWindows(period, now, earliestOf(ENROLLMENTS, included));
  const activeWindows = rollingWindows(ACTIVE_STUDENTS_SPAN, now);
  const { completionRate, averageTimeToCompleteMs } = completionStats(instructorId);
  return {
    /** False when the instructor has no published or archived course yet. */
    hasCourses: hasIncludedCourses(instructorId),
    revenue: metric(revenueWindows, (w) => revenueBetween(instructorId, w)),
    newEnrollments: metric(enrollmentWindows, (w) => enrollmentsBetween(instructorId, w)),
    activeStudents: metric(activeWindows, (w) => activeStudentsBetween(instructorId, w)),
    /** All time: completed enrollments ÷ all enrollments, or null with none. */
    completionRate,
    /** All time: mean of completedAt − enrolledAt in ms, or null with no completions. */
    averageTimeToCompleteMs,
    revenueSeries: revenueSeries(instructorId, period.grouping, revenueWindows.current),
    /** Per-course rows for the course table. */
    courses: courseRows(instructorId, {
      revenue: revenueWindows.current,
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
    .where(and(eq(purchases.courseId, courseId), within(purchases.createdAt, window)))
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
  const bestAttempts = db
    .select({
      quizId: quizAttempts.quizId,
      passed: sql<number>`max(${quizAttempts.passed})`.as("best_attempt_passed"),
    })
    .from(quizAttempts)
    .groupBy(quizAttempts.quizId, quizAttempts.userId)
    .as("best_attempts");

  return db
    .select({
      quizId: quizzes.id,
      title: quizzes.title,
      lessonTitle: lessons.title,
      attempted: sql<number>`count(${bestAttempts.quizId})`,
      passed: sql<number>`coalesce(sum(${bestAttempts.passed}), 0)`,
    })
    .from(quizzes)
    .innerJoin(lessons, eq(quizzes.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .leftJoin(bestAttempts, eq(bestAttempts.quizId, quizzes.id))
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

  const earliest = earliestOf(PURCHASES, eq(courses.id, course.id));
  const { current } = resolveWindows(period, now, earliest);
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
