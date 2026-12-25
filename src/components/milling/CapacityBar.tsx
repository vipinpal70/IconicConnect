import { capacityText, type Capacity } from "@/src/lib/milling/capacity-view";

/** How much of its monthly capacity a centre has used. */
export function CapacityBar({ capacity }: { capacity: Capacity }) {
  const percent = capacity.percent ?? 0;
  const color = capacity.full ? "bg-red-500" : percent >= 80 ? "bg-amber-500" : "bg-emerald-500";
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-foreground">{capacityText(capacity)}</p>
      {capacity.limit !== null && (
        <div className="h-1.5 rounded-full bg-muted overflow-hidden" aria-hidden>
          <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(percent, 100)}%` }} />
        </div>
      )}
    </div>
  );
}
