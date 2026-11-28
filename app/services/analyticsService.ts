import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "~/db";
import {
  courses,
  CourseStatus,
  enrollments,
  lessonProgress,
  LessonProgressStatus,
  lessons,
  modules,
  purchases,
  videoWatchEvents,
} from "~/db/schema";
import {
  getActivityWindows,
  getBucketStarts,
  getPeriodWindow,
  type DateRange,
  type Period,
  type PeriodComparison,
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

function countEnrollmentsBetween(
  instructorId: number,
  { start, end }: DateRange
) {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(
      and(
        reportableCoursesOf(instructorId),
        gte(enrollments.enrolledAt, start.toISOString()),
        lt(enrollments.enrolledAt, end.toISOString())
      )
    )
    .get();
  return row?.count ?? 0;
}

/** Ids of every lesson in the instructor's reportable courses, as a subquery. */
function reportableLessonIds(instructorId: number) {
  return db
    .select({ id: lessons.id })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(reportableCoursesOf(instructorId));
}

/**
 * Distinct users who watched video or completed a lesson (with a completion
 * date) in the instructor's reportable courses during the range.
 */
function countActiveStudentsBetween(
  instructorId: number,
  { start, end }: DateRange
) {
  const from = start.toISOString();
  const to = end.toISOString();
  const watchers = db
    .select({ userId: videoWatchEvents.userId })
    .from(videoWatchEvents)
    .where(
      and(
        inArray(videoWatchEvents.lessonId, reportableLessonIds(instructorId)),
        gte(videoWatchEvents.createdAt, from),
        lt(videoWatchEvents.createdAt, to)
      )
    );
  const completers = db
    .select({ userId: lessonProgress.userId })
    .from(lessonProgress)
    .where(
      and(
        inArray(lessonProgress.lessonId, reportableLessonIds(instructorId)),
        eq(lessonProgress.status, LessonProgressStatus.Completed),
        gte(lessonProgress.completedAt, from),
        lt(lessonProgress.completedAt, to)
      )
    );
  // UNION de-duplicates, so a user who did both counts once.
  return watchers.union(completers).all().length;
}

/**
 * All-time completion figures from enrollment completion timestamps. With no
 * enrollments there is no rate; with no completions there is no average.
 */
function completionStats(instructorId: number) {
  const rows = db
    .select({
      enrolledAt: enrollments.enrolledAt,
      completedAt: enrollments.completedAt,
    })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(reportableCoursesOf(instructorId))
    .all();
  const durations = rows.flatMap((row) =>
    row.completedAt
      ? [Date.parse(row.completedAt) - Date.parse(row.enrolledAt)]
      : []
  );
  return {
    completionRate: rows.length ? durations.length / rows.length : null,
    averageTimeToCompleteMs: durations.length
      ? durations.reduce((total, ms) => total + ms, 0) / durations.length
      : null,
  };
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
  const activity = getActivityWindows(now);
  const newEnrollments: PeriodComparison = {
    // "All time" counts every enrollment, not just those since the first sale.
    current: countEnrollmentsBetween(
      instructorId,
      period === "all" ? { start: new Date(0), end: window.end } : window
    ),
    previous: window.previous
      ? countEnrollmentsBetween(instructorId, window.previous)
      : null,
  };
  return {
    hasReportableCourses: hasReportableCourses(instructorId),
    revenue: {
      current: sumAmounts(current),
      previous: window.previous
        ? sumAmounts(purchasesBetween(instructorId, window.previous))
        : null,
    },
    newEnrollments,
    activeStudents: {
      current: countActiveStudentsBetween(instructorId, activity.current),
      previous: countActiveStudentsBetween(instructorId, activity.previous),
    },
    ...completionStats(instructorId),
    grouping: window.grouping,
    series: bucketRevenue(window, current),
  };
}
