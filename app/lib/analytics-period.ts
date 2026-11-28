// ─── Analytics Period ───
// The reporting periods offered on the instructor dashboard, kept in the
// `period` search param. Pure and database-free so the picker can import it.

export const PERIODS = ["7d", "30d", "90d", "12m", "all"] as const;

export type Period = (typeof PERIODS)[number];

export const DEFAULT_PERIOD: Period = "30d";

export function readPeriod(value: string | null | undefined): Period {
  return (PERIODS as readonly string[]).includes(value ?? "")
    ? (value as Period)
    : DEFAULT_PERIOD;
}

export const PERIOD_LABELS: Record<Period, string> = {
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  "12m": "Last 12 months",
  all: "All time",
};

export type Grouping = "day" | "week" | "month";

/** A half-open UTC interval: start inclusive, end exclusive. */
export type DateRange = { start: Date; end: Date };

export type PeriodWindow = DateRange & {
  /** The equally long window immediately before; null for "all". */
  previous: DateRange | null;
  grouping: Grouping;
};

/** A figure for the selected period beside the one before; null when there is no comparison. */
export type PeriodComparison = { current: number; previous: number | null };

/** One chart bar: revenue in cents for the bucket starting on `date`. */
export type RevenueBucket = { date: string; revenue: number };

export const DAY_MS = 86_400_000;

function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
}

function startOfUtcMonth(date: Date, offsetMonths = 0): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offsetMonths, 1)
  );
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

function dayWindow(now: Date, days: number, grouping: Grouping): PeriodWindow {
  const end = addDays(startOfUtcDay(now), 1);
  const start = addDays(end, -days);
  return {
    start,
    end,
    previous: { start: addDays(start, -days), end: start },
    grouping,
  };
}

/**
 * The UTC window a period covers, ending at the close of the day (or, for
 * monthly periods, the month) containing `now`. "All time" begins at the
 * month of `earliest` — the first relevant purchase — or this month if none.
 */
export function getPeriodWindow(
  period: Period,
  now: Date,
  earliest?: Date | null
): PeriodWindow {
  switch (period) {
    case "7d":
      return dayWindow(now, 7, "day");
    case "30d":
      return dayWindow(now, 30, "day");
    case "90d":
      return dayWindow(now, 90, "week");
    case "12m": {
      const end = startOfUtcMonth(now, 1);
      const start = startOfUtcMonth(now, -11);
      return {
        start,
        end,
        previous: { start: startOfUtcMonth(now, -23), end: start },
        grouping: "month",
      };
    }
    case "all": {
      const first = earliest && earliest < now ? earliest : now;
      return {
        start: startOfUtcMonth(first),
        end: startOfUtcMonth(now, 1),
        previous: null,
        grouping: "month",
      };
    }
  }
}

export const ACTIVITY_WINDOW_DAYS = 7;

/**
 * Student activity always covers the 7 days ending at `now`, compared with
 * the 7 days before, whatever period is selected.
 */
export function getActivityWindows(now: Date): {
  current: DateRange;
  previous: DateRange;
} {
  const start = addDays(now, -ACTIVITY_WINDOW_DAYS);
  return {
    current: { start, end: now },
    previous: { start: addDays(start, -ACTIVITY_WINDOW_DAYS), end: start },
  };
}

/**
 * The start of every chart bucket in a window, oldest first. Weeks run in
 * 7-day steps from the window start, so the last one may be short.
 */
export function getBucketStarts(window: PeriodWindow): Date[] {
  const starts: Date[] = [];
  let cursor = window.start;
  while (cursor < window.end) {
    starts.push(cursor);
    cursor =
      window.grouping === "day"
        ? addDays(cursor, 1)
        : window.grouping === "week"
          ? addDays(cursor, 7)
          : startOfUtcMonth(cursor, 1);
  }
  return starts;
}
