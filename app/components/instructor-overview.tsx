import { Link } from "react-router";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { BarChart3, TrendingDown, TrendingUp } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "~/components/ui/chart";
import { PERIODS, type Grouping, type Period } from "~/lib/analytics-period";
import { cn, formatCurrency } from "~/lib/utils";
// Type-only: erased at build time, so the service (and ~/db) never reach the client.
import type { Metric, getInstructorOverview } from "~/services/analyticsService";

export type InstructorOverviewData = ReturnType<typeof getInstructorOverview>;

const formatCount = (n: number) => n.toLocaleString("en-US");

function formatDuration(ms: number) {
  const days = ms / 86_400_000;
  if (days >= 1) return `${days.toFixed(1).replace(/\.0$/, "")} days`;
  const hours = ms / 3_600_000;
  if (hours >= 1) return `${hours.toFixed(1).replace(/\.0$/, "")} hours`;
  return `${Math.max(1, Math.round(ms / 60_000))} min`;
}

const chartConfig = {
  revenue: { label: "Revenue", color: "var(--chart-1)" },
} satisfies ChartConfig;

function formatBucket(start: string, grouping: Grouping) {
  const date = new Date(`${start}T00:00:00.000Z`);
  return grouping === "month"
    ? date.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function PeriodPicker({ period }: { period: Period }) {
  return (
    <div className="inline-flex flex-wrap gap-1 rounded-lg bg-muted p-1">
      {PERIODS.map((p) => (
        <Link
          key={p.key}
          to={`?period=${p.key}`}
          preventScrollReset
          replace
          className={cn(
            "rounded-md px-3 py-1 text-sm font-medium transition-colors",
            p.key === period.key
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          )}
          aria-current={p.key === period.key ? "page" : undefined}
        >
          {p.label}
        </Link>
      ))}
    </div>
  );
}

function Comparison({
  metric,
  format,
  label = "previous period",
}: {
  metric: Metric;
  format: (n: number) => string;
  label?: string;
}) {
  if (metric.previous === null) return null;

  const { value, previous } = metric;
  const change = previous === 0 ? null : ((value - previous) / previous) * 100;
  const up = value >= previous;
  const Icon = up ? TrendingUp : TrendingDown;

  return (
    <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
      <Icon className={cn("size-3.5", up ? "text-green-600" : "text-red-600")} />
      {change === null ? "" : `${change >= 0 ? "+" : ""}${change.toFixed(0)}% `}
      vs {format(previous)} {label}
    </p>
  );
}

function SummaryCard({
  title,
  value,
  children,
}: {
  title: string;
  value: string;
  children?: React.ReactNode;
}) {
  return (
    <Card className="gap-2">
      <CardHeader>
        <CardDescription>{title}</CardDescription>
        <CardTitle className="text-2xl">{value}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

const formatRate = (rate: number | null) =>
  rate === null ? "—" : `${Math.round(rate * 100)}%`;

const headerCell =
  "px-4 py-3 text-xs font-medium uppercase tracking-wider text-muted-foreground";

function CourseTable({
  rows,
  period,
}: {
  rows: InstructorOverviewData["courses"];
  period: Period;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Courses</CardTitle>
        <CardDescription>
          Revenue and enrollments for {period.label.toLowerCase()}; completion is all time,
          active students the last 7 days
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-border bg-muted/50">
                <th className={cn(headerCell, "text-left")}>Course</th>
                <th className={cn(headerCell, "text-right")}>Revenue</th>
                <th className={cn(headerCell, "text-right")}>New enrollments</th>
                <th className={cn(headerCell, "text-right")}>Completion (all time)</th>
                <th className={cn(headerCell, "text-right")}>Active (7 days)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.courseId} className="border-b border-border last:border-0">
                  <td className="px-4 py-3">
                    <Link
                      to={`/instructor/${row.courseId}/analytics?period=${period.key}`}
                      className="font-medium hover:underline"
                    >
                      {row.title}
                    </Link>
                    {row.status === "archived" && (
                      <span className="ml-2 text-xs text-muted-foreground">Archived</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {formatCurrency(row.revenue)}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {formatCount(row.newEnrollments)}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {formatRate(row.completionRate)}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {formatCount(row.activeStudents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

const Note = ({ children }: { children: React.ReactNode }) => (
  <p className="mt-1 text-xs text-muted-foreground">{children}</p>
);

export function InstructorOverview({
  overview,
  period,
}: {
  overview: InstructorOverviewData;
  period: Period;
}) {
  if (!overview.hasCourses) {
    return (
      <Card className="mb-8">
        <CardContent className="flex flex-col items-center py-10 text-center">
          <BarChart3 className="mb-3 size-10 text-muted-foreground/50" />
          <h2 className="text-lg font-medium">Publish a course to start seeing analytics</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Revenue and student activity for your published courses will appear here.
          </p>
        </CardContent>
      </Card>
    );
  }

  const hasSales = overview.revenueSeries.some((b) => b.revenue > 0);

  return (
    <section className="mb-10 space-y-4" aria-label="Analytics overview">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Overview</h2>
        <PeriodPicker period={period} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <SummaryCard title="Revenue" value={formatCurrency(overview.revenue.value)}>
          <Comparison metric={overview.revenue} format={formatCurrency} />
        </SummaryCard>
        <SummaryCard title="New enrollments" value={formatCount(overview.newEnrollments.value)}>
          <Comparison metric={overview.newEnrollments} format={formatCount} />
        </SummaryCard>
        <SummaryCard title="Active students" value={formatCount(overview.activeStudents.value)}>
          <Note>Last 7 days, whatever the period</Note>
          <Comparison
            metric={overview.activeStudents}
            format={formatCount}
            label="the 7 days before"
          />
        </SummaryCard>
        <SummaryCard
          title="Completion rate (all time)"
          value={formatRate(overview.completionRate)}
        >
          <Note>Of all enrollments in your courses</Note>
        </SummaryCard>
        <SummaryCard
          title="Avg. time to complete (all time)"
          value={
            overview.averageTimeToCompleteMs === null
              ? "—"
              : formatDuration(overview.averageTimeToCompleteMs)
          }
        >
          <Note>From enrolling to finishing</Note>
        </SummaryCard>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Revenue over time</CardTitle>
          <CardDescription>{period.label}</CardDescription>
        </CardHeader>
        <CardContent>
          {!hasSales && (
            <p className="mb-2 text-sm text-muted-foreground">No sales in this period yet.</p>
          )}
          <ChartContainer config={chartConfig} className="aspect-auto h-64 w-full">
            <BarChart data={overview.revenueSeries} margin={{ left: 8, right: 8 }}>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="start"
                tickLine={false}
                axisLine={false}
                minTickGap={24}
                tickFormatter={(start: string) => formatBucket(start, period.grouping)}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={64}
                tickFormatter={(cents: number) => formatCurrency(cents).replace(/\.00$/, "")}
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    labelFormatter={(start) => formatBucket(String(start), period.grouping)}
                    formatter={(value) => formatCurrency(Number(value))}
                  />
                }
              />
              <Bar dataKey="revenue" fill="var(--color-revenue)" radius={4} />
            </BarChart>
          </ChartContainer>
        </CardContent>
      </Card>

      <CourseTable rows={overview.courses} period={period} />
    </section>
  );
}
