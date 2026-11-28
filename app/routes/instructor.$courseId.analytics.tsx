import { Link, data, isRouteErrorResponse } from "react-router";
import type { Route } from "./+types/instructor.$courseId.analytics";
import { requireUserId } from "~/lib/access.server";
import { getCourseById } from "~/services/courseService";
import { getUserById } from "~/services/userService";
import { getCourseAnalytics, readPeriod } from "~/services/analyticsService";
import { UserRole } from "~/db/schema";
import { PeriodPicker } from "~/components/instructor-overview";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Button } from "~/components/ui/button";
import { formatCurrency } from "~/lib/utils";
import { AlertTriangle, ArrowLeft } from "lucide-react";

export function meta({ loaderData }: Route.MetaArgs) {
  const title = loaderData?.analytics.course.title ?? "Course";
  return [
    { title: `Analytics: ${title} — Cadence` },
    { name: "description", content: `Analytics for ${title}` },
  ];
}

export async function loader({ params, request }: Route.LoaderArgs) {
  const userId = await requireUserId(request);
  const user = getUserById(userId);

  if (!user || user.role !== UserRole.Instructor) {
    throw data("Only instructors can access course analytics.", { status: 403 });
  }

  const courseId = parseInt(params.courseId, 10);
  if (isNaN(courseId)) {
    throw data("Invalid course ID.", { status: 400 });
  }

  const course = getCourseById(courseId);
  if (!course) {
    throw data("Course not found.", { status: 404 });
  }
  if (course.instructorId !== userId) {
    throw data("You can only view analytics for your own courses.", { status: 403 });
  }

  const period = readPeriod(new URL(request.url).searchParams.get("period"));
  const analytics = getCourseAnalytics(userId, courseId, period, new Date());
  if (!analytics) {
    // Owned but not published or archived.
    throw data("Analytics are available once the course is published.", { status: 404 });
  }

  return { analytics, period };
}

function percent(part: number, whole: number) {
  return whole === 0 ? 0 : Math.round((part / whole) * 100);
}

function Bar({ value }: { value: number }) {
  return (
    <div className="h-2 w-full rounded-full bg-muted">
      <div className="h-2 rounded-full bg-primary" style={{ width: `${value}%` }} />
    </div>
  );
}

function EmptyState({ children }: { children: React.ReactNode }) {
  return <p className="py-4 text-center text-sm text-muted-foreground">{children}</p>;
}

export default function CourseAnalytics({ loaderData }: Route.ComponentProps) {
  const { analytics, period } = loaderData;
  const { course, enrolledStudents, funnel, quizzes, revenue, revenueByCountry, seats } =
    analytics;

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      {/* Breadcrumb */}
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/instructor" className="hover:text-foreground">
          My Courses
        </Link>
        <span className="mx-2">/</span>
        <Link to={`/instructor/${course.id}`} className="hover:text-foreground">
          {course.title}
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Analytics</span>
      </nav>

      <Link
        to={`/instructor/${course.id}`}
        className="mb-4 inline-flex items-center text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="mr-1 size-4" />
        Back to Course Editor
      </Link>

      <div className="mb-8">
        <h1 className="text-3xl font-bold">Course Analytics</h1>
        <p className="mt-1 text-muted-foreground">{course.title}</p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Lesson drop-off funnel */}
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Lesson drop-off</CardTitle>
            <CardDescription>
              All time · share of {enrolledStudents} enrolled{" "}
              {enrolledStudents === 1 ? "student" : "students"} who completed each lesson
            </CardDescription>
          </CardHeader>
          <CardContent>
            {funnel.length === 0 ? (
              <EmptyState>This course has no lessons yet.</EmptyState>
            ) : enrolledStudents === 0 ? (
              <EmptyState>No students enrolled yet.</EmptyState>
            ) : (
              <div className="space-y-6">
                {funnel.map((mod) => (
                  <div key={mod.moduleId}>
                    <h3 className="mb-2 text-sm font-semibold">{mod.moduleTitle}</h3>
                    <ul className="space-y-2">
                      {mod.lessons.map((lesson) => {
                        const rate = percent(lesson.completed, enrolledStudents);
                        return (
                          <li
                            key={lesson.lessonId}
                            className="grid grid-cols-[minmax(0,1fr)_8rem_6rem] items-center gap-3 text-sm"
                          >
                            <span className="truncate">{lesson.title}</span>
                            <Bar value={rate} />
                            <span className="text-right text-muted-foreground">
                              {rate}% ({lesson.completed})
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Quiz pass rates */}
        <Card>
          <CardHeader>
            <CardTitle>Quiz pass rates</CardTitle>
            <CardDescription>All time · based on each student's best attempt</CardDescription>
          </CardHeader>
          <CardContent>
            {quizzes.length === 0 ? (
              <EmptyState>This course has no quizzes.</EmptyState>
            ) : (
              <ul className="space-y-3">
                {quizzes.map((quiz) => (
                  <li key={quiz.quizId} className="flex items-center justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{quiz.title}</p>
                      <p className="truncate text-xs text-muted-foreground">{quiz.lessonTitle}</p>
                    </div>
                    {quiz.attempted === 0 ? (
                      <span className="shrink-0 text-muted-foreground">Not yet attempted</span>
                    ) : (
                      <span className="shrink-0 text-right">
                        <span className="font-medium">
                          {percent(quiz.passed, quiz.attempted)}%
                        </span>{" "}
                        <span className="text-muted-foreground">
                          ({quiz.passed} of {quiz.attempted} passed)
                        </span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Team seats */}
        <Card>
          <CardHeader>
            <CardTitle>Team seats</CardTitle>
            <CardDescription>Seats sold through team purchases vs redeemed</CardDescription>
          </CardHeader>
          <CardContent>
            {seats.sold === 0 ? (
              <EmptyState>No team purchases yet.</EmptyState>
            ) : (
              <div className="space-y-3">
                <div className="flex items-baseline justify-between text-sm">
                  <span>
                    <span className="text-2xl font-semibold">{seats.redeemed}</span> of{" "}
                    {seats.sold} redeemed
                  </span>
                  <span className="text-muted-foreground">
                    {seats.sold - seats.redeemed} unused
                  </span>
                </div>
                <Bar value={percent(seats.redeemed, seats.sold)} />
              </div>
            )}
          </CardContent>
        </Card>

        {/* Revenue by country */}
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5">
              <CardTitle>Revenue by country</CardTitle>
              <CardDescription>
                {period.label} · {formatCurrency(revenue)} total
              </CardDescription>
            </div>
            <PeriodPicker period={period} />
          </CardHeader>
          <CardContent>
            {revenueByCountry.length === 0 ? (
              <EmptyState>No sales in this period.</EmptyState>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs uppercase tracking-wider text-muted-foreground">
                    <th className="py-2 font-medium">Country</th>
                    <th className="py-2 text-right font-medium">Purchases</th>
                    <th className="py-2 text-right font-medium">Revenue</th>
                    <th className="py-2 text-right font-medium">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {revenueByCountry.map((row) => (
                    <tr key={row.country ?? "unknown"} className="border-b border-border last:border-0">
                      <td className="py-2">{row.country ?? "Unknown"}</td>
                      <td className="py-2 text-right">{row.purchases}</td>
                      <td className="py-2 text-right">{formatCurrency(row.revenue)}</td>
                      <td className="py-2 text-right text-muted-foreground">
                        {percent(row.revenue, revenue)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading course analytics.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 404) {
      title = "Analytics unavailable";
    } else if (error.status === 401) {
      title = "Sign in required";
    } else if (error.status === 403) {
      title = "Access denied";
    } else {
      title = `Error ${error.status}`;
    }
    message = typeof error.data === "string" ? error.data : error.statusText;
  }

  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6">
      <div className="text-center">
        <AlertTriangle className="mx-auto mb-4 size-12 text-muted-foreground" />
        <h1 className="mb-2 text-2xl font-bold">{title}</h1>
        <p className="mb-6 text-muted-foreground">{message}</p>
        <div className="flex items-center justify-center gap-3">
          <Link to="/instructor">
            <Button variant="outline">My Courses</Button>
          </Link>
          <Link to="/">
            <Button>Go Home</Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
