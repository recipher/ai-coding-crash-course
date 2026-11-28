import { Link } from "react-router";
import { PERIODS, type Period } from "~/lib/analytics-period";
import { cn } from "~/lib/utils";

/** Switches the analytics period by updating the `period` search param. */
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
