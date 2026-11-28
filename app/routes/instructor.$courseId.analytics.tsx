import { Link, data, isRouteErrorResponse } from "react-router";
import type { Route } from "./+types/instructor.$courseId.analytics";
import { UserRole } from "~/db/schema";
import { requireUserId } from "~/lib/access.server";
import {
  readPeriod,
  PERIOD_LABELS,
  type Period,
} from "~/lib/analytics-period";
import { formatCurrency } from "~/lib/utils";
import { getCourseById } from "~/services/courseService";
import { getUserById } from "~/services/userService";
import {
  getCourseAnalytics,
  type CourseAnalytics,
} from "~/services/analyticsService";
import { PeriodPicker } from "~/components/period-picker";
import { Button } from "~/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "~/components/ui/card";
import {
  AlertTriangle,
  ArrowLeft,
  Award,
  Globe,
  TicketCheck,
  TrendingDown,
} from "lucide-react";

// ─── Course Analytics ───
// One course's lesson funnel, quiz pass rates, revenue by country and team
// seats, for the instructor who owns it. Admins and students get 403; drafts
// and unknown courses 404.

export function meta({ loaderData }: Route.MetaArgs) {
  const title = loaderData?.analytics.course.title ?? "Course Analytics";
  return [
    { title: `Analytics: ${title} — Cadence` },
    { name: "description", content: `Analytics for ${title}` },
  ];
}

export async function loader({ params, request }: Route.LoaderArgs) {
  const userId = await requireUserId(request);
  const user = getUserById(userId);

  if (!user || user.role !== UserRole.Instructor) {
    throw data("Only the course's instructor can view its analytics.", {
      status: 403,
    });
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
    throw data("You can only view analytics for your own courses.", {
      status: 403,
    });
  }

  const period = readPeriod(new URL(request.url).searchParams.get("period"));
  const analytics = getCourseAnalytics(userId, courseId, period, new Date());

  // Owned but not reportable: a draft.
  if (!analytics) {
    throw data("Analytics are available once the course is published.", {
      status: 404,
    });
  }

  return { period, analytics };
}

function percent(rate: number) {
  return `${Math.round(rate * 100)}%`;
}

function EmptyState({
  icon: Icon,
  children,
}: {
  icon: typeof Globe;
  children: React.ReactNode;
}) {
  return (
    <div className="py-8 text-center text-sm text-muted-foreground">
      <Icon className="mx-auto mb-2 size-8 text-muted-foreground/50" />
      {children}
    </div>
  );
}

function FunnelSection({ funnel }: { funnel: CourseAnalytics["funnel"] }) {
  const hasLessons = funnel.modules.length > 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Lesson drop-off</CardTitle>
        <CardDescription>
          All time · share of {funnel.enrolledCount} enrolled{" "}
          {funnel.enrolledCount === 1 ? "student" : "students"} who completed
          each lesson
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!hasLessons ? (
          <EmptyState icon={TrendingDown}>This course has no lessons yet.</EmptyState>
        ) : funnel.enrolledCount === 0 ? (
          <EmptyState icon={TrendingDown}>No students enrolled yet.</EmptyState>
        ) : (
          <div className="space-y-6">
            {funnel.modules.map((mod) => (
              <div key={mod.id}>
                <h3 className="mb-2 text-sm font-semibold">{mod.title}</h3>
                <ul className="space-y-2">
                  {mod.lessons.map((lesson) => (
                    <li
                      key={lesson.id}
                      className="grid grid-cols-[1fr_12rem_6rem] items-center gap-4 text-sm"
                    >
                      <span className="truncate">{lesson.title}</span>
                      <div className="h-2 rounded-full bg-muted">
                        <div
                          className="h-2 rounded-full bg-primary"
                          style={{
                            width: percent(lesson.completionRate ?? 0),
                          }}
                        />
                      </div>
                      <span className="text-right tabular-nums text-muted-foreground">
                        {lesson.completedCount} ·{" "}
                        {percent(lesson.completionRate ?? 0)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function QuizSection({ quizzes }: { quizzes: CourseAnalytics["quizzes"] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Quiz pass rates</CardTitle>
        <CardDescription>
          All time · based on each student's best attempt
        </CardDescription>
      </CardHeader>
      <CardContent>
        {quizzes.length === 0 ? (
          <EmptyState icon={Award}>This course has no quizzes.</EmptyState>
        ) : quizzes.every((quiz) => quiz.attemptedCount === 0) ? (
          <EmptyState icon={Award}>
            No quiz attempts yet across {quizzes.length}{" "}
            {quizzes.length === 1 ? "quiz" : "quizzes"}.
          </EmptyState>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wider text-muted-foreground">
                <th className="py-2 font-medium">Quiz</th>
                <th className="py-2 text-right font-medium">Attempted</th>
                <th className="py-2 text-right font-medium">Passed</th>
                <th className="py-2 text-right font-medium">Pass rate</th>
              </tr>
            </thead>
            <tbody>
              {quizzes.map((quiz) => (
                <tr key={quiz.id} className="border-b border-border last:border-0">
                  <td className="py-2">
                    <p className="font-medium">{quiz.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {quiz.lessonTitle}
                    </p>
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {quiz.attemptedCount}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {quiz.passedCount}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {quiz.passRate === null ? (
                      <span className="text-muted-foreground">
                        Not yet attempted
                      </span>
                    ) : (
                      percent(quiz.passRate)
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

function RevenueSection({
  revenue,
  period,
}: {
  revenue: CourseAnalytics["revenue"];
  period: Period;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="space-y-1.5">
          <CardTitle>Revenue by country</CardTitle>
          <CardDescription>
            {PERIOD_LABELS[period]} · {formatCurrency(revenue.total)} total
          </CardDescription>
        </div>
        <PeriodPicker period={period} />
      </CardHeader>
      <CardContent>
        {revenue.byCountry.length === 0 ? (
          <EmptyState icon={Globe}>No sales in this period.</EmptyState>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wider text-muted-foreground">
                <th className="py-2 font-medium">Country</th>
                <th className="py-2 text-right font-medium">Purchases</th>
                <th className="py-2 text-right font-medium">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {revenue.byCountry.map((row) => (
                <tr
                  key={row.country ?? "unknown"}
                  className="border-b border-border last:border-0"
                >
                  <td className="py-2">{row.country ?? "Unknown"}</td>
                  <td className="py-2 text-right tabular-nums">
                    {row.purchaseCount}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {formatCurrency(row.revenue)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

function SeatsSection({ seats }: { seats: CourseAnalytics["seats"] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Team seats</CardTitle>
        <CardDescription>All time · seats sold to teams vs redeemed</CardDescription>
      </CardHeader>
      <CardContent>
        {seats.sold === 0 ? (
          <EmptyState icon={TicketCheck}>No team purchases yet.</EmptyState>
        ) : (
          <div className="grid grid-cols-2 gap-4">
            <div>
              <p className="text-sm text-muted-foreground">Sold</p>
              <p className="text-3xl font-semibold tabular-nums">
                {seats.sold}
              </p>
            </div>
            <div>
              <p className="text-sm text-muted-foreground">Redeemed</p>
              <p className="text-3xl font-semibold tabular-nums">
                {seats.redeemed}
              </p>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function CourseAnalyticsPage({
  loaderData,
}: Route.ComponentProps) {
  const { period, analytics } = loaderData;
  const { course } = analytics;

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

      <div className="space-y-6">
        <FunnelSection funnel={analytics.funnel} />
        <QuizSection quizzes={analytics.quizzes} />
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <RevenueSection revenue={analytics.revenue} period={period} />
          </div>
          <SeatsSection seats={analytics.seats} />
        </div>
      </div>
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading course analytics.";

  if (isRouteErrorResponse(error)) {
    const detail = typeof error.data === "string" ? error.data : null;
    if (error.status === 404) {
      title = "Analytics not available";
      message = detail ?? "This course doesn't exist or isn't published.";
    } else if (error.status === 401) {
      title = "Sign in required";
      message = detail ?? "Please select a user from the DevUI panel.";
    } else if (error.status === 403) {
      title = "Access denied";
      message = detail ?? "You don't have permission to view these analytics.";
    } else {
      title = `Error ${error.status}`;
      message = detail ?? error.statusText;
    }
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
