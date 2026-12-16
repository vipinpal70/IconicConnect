"use client";

import { CalendarDays } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/src/components/ui/select";
import {
  DASHBOARD_RANGES,
  DASHBOARD_RANGE_LABELS,
  isDashboardRange,
  type DashboardRange,
} from "@/src/lib/dashboard-range";

/** The period picker every dashboard shows in its header (Today … Last 90 Days). */
export function DashboardRangeFilter({
  value,
  onChange,
  className = "",
}: {
  value: DashboardRange;
  onChange: (range: DashboardRange) => void;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={(v) => isDashboardRange(v) && onChange(v)}>
      <SelectTrigger aria-label="Dashboard period" className={`h-8 w-[150px] text-xs gap-1.5 ${className}`}>
        <CalendarDays className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {DASHBOARD_RANGES.map((r) => (
          <SelectItem key={r} value={r} className="text-xs">
            {DASHBOARD_RANGE_LABELS[r]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
