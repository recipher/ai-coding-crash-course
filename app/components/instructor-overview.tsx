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

interface Metric {
  value: number;
  previous: number | null;
}

interface SeriesBucket {
  start: string;
  revenue: number;
}

export interface InstructorOverviewData {
  hasCourses: boolean;
  revenue: Metric;
  revenueSeries: SeriesBucket[];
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

function Comparison({ metric }: { metric: Metric }) {
  if (metric.previous === null) return null;

  const { value, previous } = metric;
  const change = previous === 0 ? null : ((value - previous) / previous) * 100;
  const up = value >= previous;
  const Icon = up ? TrendingUp : TrendingDown;

  return (
    <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
      <Icon className={cn("size-3.5", up ? "text-green-600" : "text-red-600")} />
      {change === null ? "" : `${change >= 0 ? "+" : ""}${change.toFixed(0)}% `}
      vs {formatCurrency(previous)} previous period
    </p>
  );
}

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

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="gap-2">
          <CardHeader>
            <CardDescription>Revenue</CardDescription>
            <CardTitle className="text-2xl">{formatCurrency(overview.revenue.value)}</CardTitle>
          </CardHeader>
          <CardContent>
            <Comparison metric={overview.revenue} />
          </CardContent>
        </Card>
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
    </section>
  );
}
