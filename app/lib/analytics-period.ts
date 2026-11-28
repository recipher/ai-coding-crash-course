// Analytics periods, shared by the analytics service and the period picker.
// Kept free of server imports so components can use it.

export type PeriodKey = "7d" | "30d" | "90d" | "12m" | "all";
export type Grouping = "day" | "week" | "month";

export interface Period {
  key: PeriodKey;
  label: string;
  grouping: Grouping;
}

export const PERIODS: readonly Period[] = [
  { key: "7d", label: "Last 7 days", grouping: "day" },
  { key: "30d", label: "Last 30 days", grouping: "day" },
  { key: "90d", label: "Last 90 days", grouping: "week" },
  { key: "12m", label: "Last 12 months", grouping: "month" },
  { key: "all", label: "All time", grouping: "month" },
];

const DEFAULT_PERIOD = PERIODS[1];

/** Reads the `period` search param, falling back to 30d when missing or invalid. */
export function readPeriod(value: string | null | undefined): Period {
  return PERIODS.find((p) => p.key === value) ?? DEFAULT_PERIOD;
}
