import { eq, and, or, sql, desc, isNull } from "drizzle-orm";
import { db } from "~/db";
import {
  lessonProgress,
  lessons,
  modules,
  courses,
  enrollments,
  LessonProgressStatus,
} from "~/db/schema";

// ─── Progress Service ───
// Handles lesson completion tracking and course progress calculation.
// Uses positional parameters (project convention).

export function getLessonProgress(userId: number, lessonId: number) {
  return db
    .select()
    .from(lessonProgress)
    .where(
      and(
        eq(lessonProgress.userId, userId),
        eq(lessonProgress.lessonId, lessonId)
      )
    )
    .get();
}

export function getLessonProgressForCourse(userId: number, courseId: number) {
  const courseModules = db
    .select({ id: modules.id })
    .from(modules)
    .where(eq(modules.courseId, courseId))
    .all();

  if (courseModules.length === 0) return [];

  const courseLessons = db
    .select({ id: lessons.id })
    .from(lessons)
    .where(or(...courseModules.map((m) => eq(lessons.moduleId, m.id)))!)
    .all();

  if (courseLessons.length === 0) return [];

  return db
    .select()
    .from(lessonProgress)
    .where(
      and(
        eq(lessonProgress.userId, userId),
        or(...courseLessons.map((l) => eq(lessonProgress.lessonId, l.id)))!
      )
    )
    .all();
}

export function markLessonComplete(userId: number, lessonId: number) {
  const existing = getLessonProgress(userId, lessonId);
  const completedAt = new Date().toISOString();

  const progress = existing
    ? db
        .update(lessonProgress)
        .set({ status: LessonProgressStatus.Completed, completedAt })
        .where(eq(lessonProgress.id, existing.id))
        .returning()
        .get()
    : db
        .insert(lessonProgress)
        .values({
          userId,
          lessonId,
          status: LessonProgressStatus.Completed,
          completedAt,
        })
        .returning()
        .get();

  const lessonCourse = db
    .select({ courseId: modules.courseId })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(eq(lessons.id, lessonId))
    .get();

  if (
    lessonCourse &&
    getCompletedLessonCount(userId, lessonCourse.courseId) ===
      getTotalLessonCount(lessonCourse.courseId)
  ) {
    db.update(enrollments)
      .set({ completedAt })
      .where(
        and(
          eq(enrollments.userId, userId),
          eq(enrollments.courseId, lessonCourse.courseId),
          isNull(enrollments.completedAt)
        )
      )
      .run();
  }

  return progress;
}

export function markLessonInProgress(userId: number, lessonId: number) {
  const existing = getLessonProgress(userId, lessonId);

  if (existing) {
    if (existing.status === LessonProgressStatus.Completed) {
      return existing;
    }
    return db
      .update(lessonProgress)
      .set({ status: LessonProgressStatus.InProgress })
      .where(eq(lessonProgress.id, existing.id))
      .returning()
      .get();
  }

  return db
    .insert(lessonProgress)
    .values({
      userId,
      lessonId,
      status: LessonProgressStatus.InProgress,
    })
    .returning()
    .get();
}

export function resetLessonProgress(userId: number, lessonId: number) {
  return db
    .delete(lessonProgress)
    .where(
      and(
        eq(lessonProgress.userId, userId),
        eq(lessonProgress.lessonId, lessonId)
      )
    )
    .returning()
    .get();
}

function getCourseLessonIds(courseId: number): number[] {
  const courseModules = db
    .select({ id: modules.id })
    .from(modules)
    .where(eq(modules.courseId, courseId))
    .all();

  if (courseModules.length === 0) return [];

  const courseLessons = db
    .select({ id: lessons.id })
    .from(lessons)
    .where(or(...courseModules.map((m) => eq(lessons.moduleId, m.id)))!)
    .all();

  return courseLessons.map((l) => l.id);
}

export function calculateProgress(
  userId: number,
  courseId: number,
  includeQuizzes: boolean,
  weightByDuration: boolean
) {
  const lessonIds = getCourseLessonIds(courseId);

  if (lessonIds.length === 0) return 0;

  if (weightByDuration) {
    const courseLessons = db
      .select({
        id: lessons.id,
        durationMinutes: lessons.durationMinutes,
      })
      .from(lessons)
      .where(or(...lessonIds.map((id) => eq(lessons.id, id)))!)
      .all();

    const totalDuration = courseLessons.reduce(
      (sum, l) => sum + (l.durationMinutes ?? 1),
      0
    );

    if (totalDuration === 0) return 0;

    const completed = db
      .select()
      .from(lessonProgress)
      .where(
        and(
          eq(lessonProgress.userId, userId),
          eq(lessonProgress.status, LessonProgressStatus.Completed),
          or(...lessonIds.map((id) => eq(lessonProgress.lessonId, id)))!
        )
      )
      .all();

    const completedIds = new Set(completed.map((p) => p.lessonId));

    const completedDuration = courseLessons
      .filter((l) => completedIds.has(l.id))
      .reduce((sum, l) => sum + (l.durationMinutes ?? 1), 0);

    return Math.round((completedDuration / totalDuration) * 100);
  }

  const completedCount = db
    .select({ count: sql<number>`count(*)` })
    .from(lessonProgress)
    .where(
      and(
        eq(lessonProgress.userId, userId),
        eq(lessonProgress.status, LessonProgressStatus.Completed),
        or(...lessonIds.map((id) => eq(lessonProgress.lessonId, id)))!
      )
    )
    .get();

  return Math.round(((completedCount?.count ?? 0) / lessonIds.length) * 100);
}

export function getCompletedLessonCount(userId: number, courseId: number) {
  const lessonIds = getCourseLessonIds(courseId);
  if (lessonIds.length === 0) return 0;

  const result = db
    .select({ count: sql<number>`count(*)` })
    .from(lessonProgress)
    .where(
      and(
        eq(lessonProgress.userId, userId),
        eq(lessonProgress.status, LessonProgressStatus.Completed),
        or(...lessonIds.map((id) => eq(lessonProgress.lessonId, id)))!
      )
    )
    .get();

  return result?.count ?? 0;
}

export function getTotalLessonCount(courseId: number) {
  return getCourseLessonIds(courseId).length;
}

export function isLessonCompleted(userId: number, lessonId: number) {
  const progress = getLessonProgress(userId, lessonId);
  return progress?.status === LessonProgressStatus.Completed;
}

export function getNextIncompleteLesson(userId: number, courseId: number) {
  const courseModules = db
    .select()
    .from(modules)
    .where(eq(modules.courseId, courseId))
    .orderBy(modules.position)
    .all();

  if (courseModules.length === 0) return null;

  for (const mod of courseModules) {
    const moduleLessons = db
      .select()
      .from(lessons)
      .where(eq(lessons.moduleId, mod.id))
      .orderBy(lessons.position)
      .all();

    for (const lesson of moduleLessons) {
      const progress = getLessonProgress(userId, lesson.id);
      if (!progress || progress.status !== LessonProgressStatus.Completed) {
        return lesson;
      }
    }
  }

  return null;
}

export function getRecentlyProgressedCourses(
  userId: number,
  limit: number = 3
) {
  return db
    .select({
      courseId: courses.id,
      courseTitle: courses.title,
      courseSlug: courses.slug,
      coverImageUrl: courses.coverImageUrl,
      lastActivityId: sql<number>`max(${lessonProgress.id})`,
    })
    .from(lessonProgress)
    .innerJoin(lessons, eq(lessonProgress.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(eq(lessonProgress.userId, userId))
    .groupBy(courses.id)
    .orderBy(desc(sql`max(${lessonProgress.id})`))
    .limit(limit)
    .all();
}

// One-off repair for enrollments whose course was finished before
// markLessonComplete started setting completedAt. Dates each completion at the
// user's latest lesson completion in the course. Returns the number updated;
// enrollments that already have completedAt are left alone, so re-runs are safe.
export function backfillEnrollmentCompletions() {
  const pending = db
    .select({
      id: enrollments.id,
      userId: enrollments.userId,
      courseId: enrollments.courseId,
    })
    .from(enrollments)
    .where(isNull(enrollments.completedAt))
    .all();

  let updated = 0;

  for (const enrollment of pending) {
    const lessonIds = getCourseLessonIds(enrollment.courseId);
    if (lessonIds.length === 0) continue;

    const completed = db
      .select({
        count: sql<number>`count(*)`,
        latest: sql<string | null>`max(${lessonProgress.completedAt})`,
      })
      .from(lessonProgress)
      .where(
        and(
          eq(lessonProgress.userId, enrollment.userId),
          eq(lessonProgress.status, LessonProgressStatus.Completed),
          or(...lessonIds.map((id) => eq(lessonProgress.lessonId, id)))!
        )
      )
      .get();

    if (completed?.count !== lessonIds.length || !completed.latest) continue;

    db.update(enrollments)
      .set({ completedAt: completed.latest })
      .where(
        and(eq(enrollments.id, enrollment.id), isNull(enrollments.completedAt))
      )
      .run();
    updated++;
  }

  return updated;
}
