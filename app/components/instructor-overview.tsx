import { useSearchParams } from "react-router";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import {
  PERIOD_LABELS,
  PERIODS,
  type Grouping,
  type Period,
  type RevenueBucket,
} from "~/lib/analytics-period";
import { formatCurrency } from "~/lib/utils";

export type InstructorOverviewProps = {
  period: Period;
  revenue: { current: number; previous: number | null };
  grouping: Grouping;
  series: RevenueBucket[];
};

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
}: InstructorOverviewProps) {
  const [, setSearchParams] = useSearchParams();

  function handlePeriodChange(value: string) {
    setSearchParams(
      (params) => {
        params.set("period", value);
        return params;
      },
      { preventScrollReset: true }
    );
  }

  return (
    <section className="mb-10" aria-labelledby="overview-heading">
      <div className="mb-4 flex items-center justify-between">
        <h2 id="overview-heading" className="text-xl font-semibold">
          Overview
        </h2>
        <Select value={period} onValueChange={handlePeriodChange}>
          <SelectTrigger className="w-40" aria-label="Period">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERIODS.map((p) => (
              <SelectItem key={p} value={p}>
                {PERIOD_LABELS[p]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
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
              <RevenueComparison
                current={revenue.current}
                previous={revenue.previous}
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
    </section>
  );
}

function RevenueComparison({
  current,
  previous,
}: {
  current: number;
  previous: number;
}) {
  const vsPrevious = `vs ${formatCurrency(previous)} in the previous period`;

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
