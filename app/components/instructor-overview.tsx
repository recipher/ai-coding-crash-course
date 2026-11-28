import { Link } from "react-router";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { BarChart3, TrendingDown, TrendingUp } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "~/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "~/components/ui/chart";
import { PeriodPicker } from "~/components/period-picker";
import {
  PERIOD_LABELS,
  DAY_MS,
  type Grouping,
  type Period,
  type PeriodComparison,
  type RevenueBucket,
} from "~/lib/analytics-period";
import { formatCurrency } from "~/lib/utils";

export type InstructorOverviewProps = {
  period: Period;
  revenue: PeriodComparison;
  grouping: Grouping;
  series: RevenueBucket[];
  newEnrollments: PeriodComparison;
  activeStudents: { current: number; previous: number };
  /** Completed ÷ all enrollments, 0–1; null with no enrollments. */
  completionRate: number | null;
  averageTimeToCompleteMs: number | null;
  courses: CourseRow[];
};

/** One course's figures, defined as the matching card's. */
export type CourseRow = {
  id: number;
  title: string;
  /** Cents, for the selected period. */
  revenue: number;
  /** For the selected period. */
  newEnrollments: number;
  /** All time; null with no enrollments. */
  completionRate: number | null;
  /** Last 7 days. */
  activeStudents: number;
};

function formatCount(n: number) {
  return n.toLocaleString("en-US");
}

function formatRate(rate: number | null) {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}

function formatTimeToComplete(ms: number | null) {
  if (ms === null) return "—";
  const days = ms / DAY_MS;
  if (days < 1) {
    const hours = Math.round(ms / 3_600_000);
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  const rounded = Math.round(days * 10) / 10;
  return `${rounded} ${rounded === 1 ? "day" : "days"}`;
}

const chartConfig = {
  revenue: { label: "Revenue", color: "var(--chart-1)" },
} satisfies ChartConfig;

// Bucket dates are UTC calendar dates; pin both locale and zone so the server
// and client render identical labels.
function formatBucket(
  date: string,
  grouping: Grouping,
  { long = false }: { long?: boolean } = {}
) {
  const options: Intl.DateTimeFormatOptions =
    grouping === "month"
      ? { month: long ? "long" : "short", year: "numeric" }
      : { month: "short", day: "numeric", ...(long && { year: "numeric" }) };
  const label = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    ...options,
    timeZone: "UTC",
  });
  return grouping === "week" && long ? `Week of ${label}` : label;
}

export function InstructorOverview({
  period,
  revenue,
  grouping,
  series,
  newEnrollments,
  activeStudents,
  completionRate,
  averageTimeToCompleteMs,
  courses,
}: InstructorOverviewProps) {
  return (
    <section className="mb-10" aria-labelledby="overview-heading">
      <div className="mb-4 flex items-center justify-between">
        <h2 id="overview-heading" className="text-xl font-semibold">
          Overview
        </h2>
        <PeriodPicker period={period} />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>Revenue</CardDescription>
            <CardTitle className="text-3xl tabular-nums">
              {formatCurrency(revenue.current)}
            </CardTitle>
          </CardHeader>
          {revenue.previous !== null && (
            <CardContent>
              <Comparison
                current={revenue.current}
                previous={revenue.previous}
                format={formatCurrency}
              />
            </CardContent>
          )}
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Revenue over time</CardTitle>
            <CardDescription>{PERIOD_LABELS[period]}</CardDescription>
          </CardHeader>
          <CardContent>
            {revenue.current === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center text-center text-sm text-muted-foreground">
                <BarChart3 className="mb-2 size-8 text-muted-foreground/50" />
                No sales in this period yet.
              </div>
            ) : (
              <ChartContainer config={chartConfig} className="h-48 w-full">
                <BarChart data={series} accessibilityLayer>
                  <CartesianGrid vertical={false} />
                  <XAxis
                    dataKey="date"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    minTickGap={24}
                    tickFormatter={(date: string) =>
                      formatBucket(date, grouping)
                    }
                  />
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    width={72}
                    tickFormatter={(cents: number) => formatCurrency(cents)}
                  />
                  <ChartTooltip
                    cursor={false}
                    content={
                      <ChartTooltipContent
                        labelFormatter={(_, payload) =>
                          formatBucket(
                            String(payload[0]?.payload?.date ?? ""),
                            grouping,
                            { long: true }
                          )
                        }
                        formatter={(value) => (
                          <span className="font-mono font-medium tabular-nums">
                            {formatCurrency(Number(value))}
                          </span>
                        )}
                      />
                    }
                  />
                  <Bar
                    dataKey="revenue"
                    fill="var(--color-revenue)"
                    radius={4}
                  />
                </BarChart>
              </ChartContainer>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="New enrollments"
          value={formatCount(newEnrollments.current)}
          comparison={
            newEnrollments.previous !== null && (
              <Comparison
                current={newEnrollments.current}
                previous={newEnrollments.previous}
                format={formatCount}
              />
            )
          }
        />
        <StatCard
          label="Active students"
          note="Last 7 days, whatever the period"
          value={formatCount(activeStudents.current)}
          comparison={
            <Comparison
              current={activeStudents.current}
              previous={activeStudents.previous}
              format={formatCount}
              previousLabel="in the 7 days before"
            />
          }
        />
        <StatCard
          label="Completion rate"
          note="All time"
          value={formatRate(completionRate)}
        />
        <StatCard
          label="Average time to complete"
          note="All time"
          value={formatTimeToComplete(averageTimeToCompleteMs)}
        />
      </div>

      <CourseTable period={period} courses={courses} />
    </section>
  );
}

function CourseTable({
  period,
  courses,
}: {
  period: Period;
  courses: CourseRow[];
}) {
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>By course</CardTitle>
        <CardDescription>
          Revenue and new enrollments: {PERIOD_LABELS[period].toLowerCase()} ·
          completion rate: all time · active students: last 7 days
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs uppercase tracking-wider text-muted-foreground">
              <th className="py-2 font-medium">Course</th>
              <th className="py-2 text-right font-medium">Revenue</th>
              <th className="py-2 text-right font-medium">New enrollments</th>
              <th className="py-2 text-right font-medium">Completion rate</th>
              <th className="py-2 text-right font-medium">Active students</th>
            </tr>
          </thead>
          <tbody>
            {courses.map((course) => (
              <tr key={course.id} className="border-b border-border last:border-0">
                <td className="py-2">
                  <Link
                    to={`/instructor/${course.id}/analytics`}
                    className="font-medium hover:text-primary hover:underline"
                  >
                    {course.title}
                  </Link>
                </td>
                <td className="py-2 text-right tabular-nums">
                  {formatCurrency(course.revenue)}
                </td>
                <td className="py-2 text-right tabular-nums">
                  {formatCount(course.newEnrollments)}
                </td>
                <td className="py-2 text-right tabular-nums">
                  {formatRate(course.completionRate)}
                </td>
                <td className="py-2 text-right tabular-nums">
                  {formatCount(course.activeStudents)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

function StatCard({
  label,
  note,
  value,
  comparison,
}: {
  label: string;
  note?: string;
  value: string;
  comparison?: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>
          {label}
          {note && <span className="block text-xs">{note}</span>}
        </CardDescription>
        <CardTitle className="text-3xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      {comparison && <CardContent>{comparison}</CardContent>}
    </Card>
  );
}

function Comparison({
  current,
  previous,
  format,
  previousLabel = "in the previous period",
}: {
  current: number;
  previous: number;
  format: (n: number) => string;
  previousLabel?: string;
}) {
  const vsPrevious = `vs ${format(previous)} ${previousLabel}`;

  if (previous === 0) {
    return <p className="text-sm text-muted-foreground">{vsPrevious}</p>;
  }

  const change = ((current - previous) / previous) * 100;
  const up = change >= 0;
  const Icon = up ? TrendingUp : TrendingDown;

  return (
    <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
      <span
        className={`inline-flex items-center gap-1 font-medium ${
          up
            ? "text-green-700 dark:text-green-400"
            : "text-red-700 dark:text-red-400"
        }`}
      >
        <Icon className="size-4" />
        {up ? "+" : ""}
        {change.toFixed(1)}%
      </span>
      {vsPrevious}
    </p>
  );
}
