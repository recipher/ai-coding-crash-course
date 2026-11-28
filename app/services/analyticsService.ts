import { and, asc, eq, gte, inArray, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import { db } from "~/db";
import {
  coupons,
  courses,
  CourseStatus,
  enrollments,
  lessonProgress,
  LessonProgressStatus,
  lessons,
  modules,
  purchases,
  quizAttempts,
  quizzes,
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

/** A condition on `courses` choosing which courses a figure covers. */
type CourseScope = SQL | undefined;

/**
 * A figure for each course in a grouped query, keyed by course id. Courses
 * with nothing to count are missing, so readers supply the empty value.
 */
type ByCourse<T> = Map<number, T>;

function byCourse<T>(rows: { courseId: number; value: T }[]): ByCourse<T> {
  return new Map(rows.map((row) => [row.courseId, row.value]));
}

/** Purchases of scoped courses made during the range. */
function purchasedWithin(scope: CourseScope, { start, end }: DateRange) {
  return and(
    scope,
    gte(purchases.createdAt, start.toISOString()),
    lt(purchases.createdAt, end.toISOString())
  );
}

function purchasesBetween(scope: CourseScope, range: DateRange) {
  return db
    .select({
      amountPaid: purchases.amountPaid,
      createdAt: purchases.createdAt,
    })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(purchasedWithin(scope, range))
    .all();
}

function revenueByCourse(scope: CourseScope, range: DateRange) {
  return byCourse(
    db
      .select({
        courseId: purchases.courseId,
        value: sql<number>`sum(${purchases.amountPaid})`,
      })
      .from(purchases)
      .innerJoin(courses, eq(purchases.courseId, courses.id))
      .where(purchasedWithin(scope, range))
      .groupBy(purchases.courseId)
      .all()
  );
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

/**
 * The first purchase matching `scope` (a condition on purchases and their
 * course), which anchors the "all time" window. Null when there is none.
 */
function earliestPurchaseDate(scope: CourseScope): Date | null {
  const row = db
    .select({ first: sql<string | null>`min(${purchases.createdAt})` })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(scope)
    .get();
  return row?.first ? new Date(row.first) : null;
}

/** Enrollments in scoped courses made during the range. */
function enrolledWithin(scope: CourseScope, { start, end }: DateRange) {
  return and(
    scope,
    gte(enrollments.enrolledAt, start.toISOString()),
    lt(enrollments.enrolledAt, end.toISOString())
  );
}

function countEnrollmentsBetween(scope: CourseScope, range: DateRange) {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(enrolledWithin(scope, range))
    .get();
  return row?.count ?? 0;
}

function enrollmentsByCourse(scope: CourseScope, range: DateRange) {
  return byCourse(
    db
      .select({
        courseId: enrollments.courseId,
        value: sql<number>`count(*)`,
      })
      .from(enrollments)
      .innerJoin(courses, eq(enrollments.courseId, courses.id))
      .where(enrolledWithin(scope, range))
      .groupBy(enrollments.courseId)
      .all()
  );
}

/**
 * Each distinct (student, course) pair where the student watched video or
 * completed a lesson (with a completion date) in a scoped course during the
 * range, as a subquery. UNION de-duplicates, so doing both counts once.
 */
function activityWithin(scope: CourseScope, { start, end }: DateRange) {
  const from = start.toISOString();
  const to = end.toISOString();
  const watchers = db
    .select({ userId: videoWatchEvents.userId, courseId: modules.courseId })
    .from(videoWatchEvents)
    .innerJoin(lessons, eq(videoWatchEvents.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(
      and(
        scope,
        gte(videoWatchEvents.createdAt, from),
        lt(videoWatchEvents.createdAt, to)
      )
    );
  const completers = db
    .select({ userId: lessonProgress.userId, courseId: modules.courseId })
    .from(lessonProgress)
    .innerJoin(lessons, eq(lessonProgress.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(
      and(
        scope,
        eq(lessonProgress.status, LessonProgressStatus.Completed),
        gte(lessonProgress.completedAt, from),
        lt(lessonProgress.completedAt, to)
      )
    );
  return watchers.union(completers).as("activity");
}

/** Distinct students active in any scoped course during the range. */
function countActiveStudentsBetween(scope: CourseScope, range: DateRange) {
  const activity = activityWithin(scope, range);
  const row = db
    .select({ count: sql<number>`count(distinct ${activity.userId})` })
    .from(activity)
    .get();
  return row?.count ?? 0;
}

function activeStudentsByCourse(scope: CourseScope, range: DateRange) {
  const activity = activityWithin(scope, range);
  return byCourse(
    db
      .select({ courseId: activity.courseId, value: sql<number>`count(*)` })
      .from(activity)
      .groupBy(activity.courseId)
      .all()
  );
}

/** Completed ÷ all enrollments, or null when there are none. */
const completionRateSql = sql<number | null>`
  cast(count(${enrollments.completedAt}) as real) / nullif(count(*), 0)`;

/**
 * All-time completion figures from enrollment completion timestamps. With no
 * enrollments there is no rate; with no completions there is no average.
 */
function completionStats(scope: CourseScope) {
  const rate = db
    .select({ value: completionRateSql })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(scope)
    .get();
  const completed = db
    .select({
      enrolledAt: enrollments.enrolledAt,
      completedAt: enrollments.completedAt,
    })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(and(scope, isNotNull(enrollments.completedAt)))
    .all();
  const durations = completed.map(
    (row) => Date.parse(row.completedAt!) - Date.parse(row.enrolledAt)
  );
  return {
    completionRate: rate?.value ?? null,
    averageTimeToCompleteMs: durations.length
      ? durations.reduce((total, ms) => total + ms, 0) / durations.length
      : null,
  };
}

function completionRateByCourse(scope: CourseScope) {
  return byCourse(
    db
      .select({ courseId: enrollments.courseId, value: completionRateSql })
      .from(enrollments)
      .innerJoin(courses, eq(enrollments.courseId, courses.id))
      .where(scope)
      .groupBy(enrollments.courseId)
      .all()
  );
}

/** The scoped courses, by title. */
function coursesIn(scope: CourseScope) {
  return db
    .select({ id: courses.id, title: courses.title })
    .from(courses)
    .where(scope)
    .orderBy(asc(courses.title), asc(courses.id))
    .all();
}

export function getInstructorOverview(
  instructorId: number,
  period: Period,
  now: Date
) {
  const scope = reportableCoursesOf(instructorId);
  const window = getPeriodWindow(
    period,
    now,
    period === "all" ? earliestPurchaseDate(scope) : null
  );
  const current = purchasesBetween(scope, window);
  const activity = getActivityWindows(now);
  // "All time" counts every enrollment, not just those since the first sale.
  const enrollmentWindow =
    period === "all" ? { start: new Date(0), end: window.end } : window;
  const newEnrollments: PeriodComparison = {
    current: countEnrollmentsBetween(scope, enrollmentWindow),
    previous: window.previous
      ? countEnrollmentsBetween(scope, window.previous)
      : null,
  };

  // One row per course. Each figure is one grouped query sharing its card's
  // filter, so the rows follow the card definitions.
  const courseList = coursesIn(scope);
  const revenue = revenueByCourse(scope, window);
  const enrolled = enrollmentsByCourse(scope, enrollmentWindow);
  const completion = completionRateByCourse(scope);
  const active = activeStudentsByCourse(scope, activity.current);

  return {
    hasReportableCourses: courseList.length > 0,
    revenue: {
      current: sumAmounts(current),
      previous: window.previous
        ? sumAmounts(purchasesBetween(scope, window.previous))
        : null,
    },
    newEnrollments,
    activeStudents: {
      current: countActiveStudentsBetween(scope, activity.current),
      previous: countActiveStudentsBetween(scope, activity.previous),
    },
    ...completionStats(scope),
    grouping: window.grouping,
    series: bucketRevenue(window, current),
    courses: courseList.map((course) => ({
      ...course,
      revenue: revenue.get(course.id) ?? 0,
      newEnrollments: enrolled.get(course.id) ?? 0,
      completionRate: completion.get(course.id) ?? null,
      activeStudents: active.get(course.id) ?? 0,
    })),
  };
}

// ─── Course Analytics ───
// One course's figures for its owning instructor. Returns null when the course
// doesn't exist, isn't theirs, or is a draft — callers treat all as not found.

function reportableCourse(instructorId: number, courseId: number) {
  return db
    .select({ id: courses.id, title: courses.title, status: courses.status })
    .from(courses)
    .where(and(eq(courses.id, courseId), reportableCoursesOf(instructorId)))
    .get();
}

/** `count` as a fraction of `total`, or null when there's nothing to divide by. */
function rateOf(count: number, total: number): number | null {
  return total === 0 ? null : count / total;
}

function enrolledCountFor(courseId: number) {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(enrollments)
    .where(eq(enrollments.courseId, courseId))
    .get();
  return row?.count ?? 0;
}

/**
 * Every lesson in module/lesson position order, grouped by module, with how
 * many enrolled students have completed it. All time.
 */
function lessonFunnel(courseId: number) {
  const enrolledCount = enrolledCountFor(courseId);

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
  const completedByLesson = new Map(
    completions.map((row) => [row.lessonId, row.count])
  );

  const rows = db
    .select({
      moduleId: modules.id,
      moduleTitle: modules.title,
      lessonId: lessons.id,
      lessonTitle: lessons.title,
    })
    .from(modules)
    .innerJoin(lessons, eq(lessons.moduleId, modules.id))
    .where(eq(modules.courseId, courseId))
    .orderBy(asc(modules.position), asc(lessons.position))
    .all();

  const grouped: {
    id: number;
    title: string;
    lessons: {
      id: number;
      title: string;
      completedCount: number;
      completionRate: number | null;
    }[];
  }[] = [];
  for (const row of rows) {
    let mod = grouped.at(-1);
    if (mod?.id !== row.moduleId) {
      mod = { id: row.moduleId, title: row.moduleTitle, lessons: [] };
      grouped.push(mod);
    }
    const completedCount = completedByLesson.get(row.lessonId) ?? 0;
    mod.lessons.push({
      id: row.lessonId,
      title: row.lessonTitle,
      completedCount,
      completionRate: rateOf(completedCount, enrolledCount),
    });
  }

  return { enrolledCount, modules: grouped };
}

/**
 * Each of the course's quizzes in course order, with how many enrolled
 * students attempted it and how many passed on their best attempt. All time.
 * A student's best attempt passes exactly when any of their attempts passed,
 * so a fail followed by a pass counts as one pass.
 */
function quizPassRates(courseId: number) {
  const courseQuizzes = db
    .select({
      id: quizzes.id,
      title: quizzes.title,
      lessonTitle: lessons.title,
    })
    .from(quizzes)
    .innerJoin(lessons, eq(quizzes.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(eq(modules.courseId, courseId))
    .orderBy(asc(modules.position), asc(lessons.position), asc(quizzes.id))
    .all();

  const bestByStudent = db
    .select({
      quizId: quizAttempts.quizId,
      passed: sql<number>`max(${quizAttempts.passed})`,
    })
    .from(quizAttempts)
    .innerJoin(quizzes, eq(quizAttempts.quizId, quizzes.id))
    .innerJoin(lessons, eq(quizzes.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(
      enrollments,
      and(
        eq(enrollments.userId, quizAttempts.userId),
        eq(enrollments.courseId, modules.courseId)
      )
    )
    .where(eq(modules.courseId, courseId))
    .groupBy(quizAttempts.quizId, quizAttempts.userId)
    .all();

  return courseQuizzes.map((quiz) => {
    const students = bestByStudent.filter((row) => row.quizId === quiz.id);
    const attemptedCount = students.length;
    const passedCount = students.filter((row) => row.passed === 1).length;
    return {
      ...quiz,
      attemptedCount,
      passedCount,
      passRate: rateOf(passedCount, attemptedCount),
    };
  });
}

/**
 * The course's purchases in the period grouped by buyer country, highest
 * revenue first. A team purchase is one row, so it counts once at its full
 * amount. `country` is null for purchases with no recorded country.
 */
function revenueByCountry(courseId: number, period: Period, now: Date) {
  const { start, end } = getPeriodWindow(
    period,
    now,
    period === "all"
      ? earliestPurchaseDate(eq(purchases.courseId, courseId))
      : null
  );

  const byCountry = db
    .select({
      country: purchases.country,
      revenue: sql<number>`sum(${purchases.amountPaid})`,
      purchaseCount: sql<number>`count(*)`,
    })
    .from(purchases)
    .where(
      and(
        eq(purchases.courseId, courseId),
        gte(purchases.createdAt, start.toISOString()),
        lt(purchases.createdAt, end.toISOString())
      )
    )
    .groupBy(purchases.country)
    .all()
    .sort(
      (a, b) =>
        b.revenue - a.revenue ||
        (a.country === null ? 1 : 0) - (b.country === null ? 1 : 0) ||
        (a.country ?? "").localeCompare(b.country ?? "")
    );

  return {
    total: byCountry.reduce((total, row) => total + row.revenue, 0),
    byCountry,
  };
}

/** Coupons generated by the course's team purchases vs redeemed. All time. */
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

/** Whether a course's status has analytics: published or archived, not draft. */
export function hasCourseAnalytics(status: CourseStatus) {
  return REPORTED_STATUSES.includes(status);
}

export type CourseAnalytics = NonNullable<
  ReturnType<typeof getCourseAnalytics>
>;

export function getCourseAnalytics(
  instructorId: number,
  courseId: number,
  period: Period,
  now: Date
) {
  const course = reportableCourse(instructorId, courseId);
  if (!course) return null;

  return {
    course,
    funnel: lessonFunnel(courseId),
    quizzes: quizPassRates(courseId),
    revenue: revenueByCountry(courseId, period, now),
    seats: teamSeats(courseId),
  };
}
