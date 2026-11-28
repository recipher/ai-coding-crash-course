import { useSearchParams } from "react-router";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { PERIOD_LABELS, PERIODS, type Period } from "~/lib/analytics-period";

/** Selects the reporting period, kept in the `period` search param. */
export function PeriodPicker({ period }: { period: Period }) {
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
  );
}
