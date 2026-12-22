"use client";

import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { Card, CardContent } from "@/src/components/ui/card";

export interface KpiItem {
  key: string;
  label: string;
  value: number | string;
  icon: LucideIcon;
  /** Tailwind text and background classes for the icon chip. */
  color: string;
  bg: string;
  /** The case list filtered to exactly the cases this card counts (fix-dashboard-kpi-plan.md §7.3). */
  href?: string;
  /** Small line under the number. */
  hint?: string;
  /** Pulsing red border (open holds). */
  alert?: boolean;
}

/**
 * One labelled row of KPI cards. Every dashboard shows two: "Right now" (open work, not affected by the
 * period) and the period row (received / finished in it), so it is clear which numbers the filter moves.
 */
export function KpiRow({
  title,
  subtitle,
  items,
  loading = false,
  updating = false,
  size = "sm",
  gridClassName,
}: {
  title: string;
  subtitle: string;
  items: KpiItem[];
  loading?: boolean;
  /** Dimmed while a new period loads (old numbers stay visible). */
  updating?: boolean;
  size?: "sm" | "lg";
  gridClassName: string;
}) {
  const lg = size === "lg";
  // "—" (nothing to average yet) is read out as nothing or "dash" by screen readers.
  const spoken = (v: number | string) => (v === "—" ? "none yet" : String(v));
  // Keep the numbers on one line across the row: a card without a hint gets an empty hint line when another has one.
  const anyHint = items.some((k) => k.hint);
  return (
    <section aria-label={title} className="space-y-1.5">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className={`${lg ? "text-xs" : "text-[10px]"} font-semibold uppercase tracking-wider text-foreground`}>{title}</h2>
        <p className={`${lg ? "text-xs" : "text-[10px]"} text-muted-foreground`}>{subtitle}</p>
      </div>
      <div className={`grid ${gridClassName} ${lg ? "gap-4" : "gap-3"} transition-opacity ${updating ? "opacity-60" : ""}`} aria-busy={updating}>
        {items.map((k) => {
          const card = (
            <Card
              className={`h-full shadow-card transition-all border-border/50 ${k.href ? "hover:shadow-glow cursor-pointer" : ""} ${k.alert ? "border-red-500 shadow-[0_0_10px_rgba(239,68,68,0.35)] motion-safe:animate-pulse ring-1 ring-red-500/30 bg-red-500/5" : ""}`}
            >
              {/* Label and icon on top; the number sits at the bottom, so numbers line up even when labels wrap. */}
              <CardContent className={`h-full flex flex-col ${lg ? "p-5" : "p-3.5"}`}>
                <div className="flex items-start justify-between gap-2">
                  <p className={`min-w-0 ${lg ? "text-xs" : "text-[10px] font-semibold uppercase tracking-wide leading-tight"} text-muted-foreground`}>{k.label}</p>
                  <div className={`${lg ? "p-2.5 rounded-xl" : "p-1.5 rounded-lg shadow-sm"} shrink-0 ${k.bg} ${k.color}`}>
                    <k.icon className={lg ? "h-4 w-4" : "h-3.5 w-3.5"} aria-hidden="true" />
                  </div>
                </div>
                <div className="mt-auto pt-1">
                  <p className={`${lg ? "text-3xl" : "text-2xl"} font-semibold text-foreground`}>{loading ? "…" : k.value}</p>
                  {anyHint && (
                    <p className={`${lg ? "text-[11px] mt-1" : "text-[10px] mt-0.5"} text-muted-foreground`}>{k.hint ?? "\u00a0"}</p>
                  )}
                </div>
              </CardContent>
            </Card>
          );
          return k.href ? (
            <Link
              key={k.key}
              href={k.href}
              className="block h-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={`${k.label}: ${loading ? "loading" : spoken(k.value)}${k.hint ? ` (${k.hint.replace("→", "to")})` : ""}. Open these cases`}
            >
              {card}
            </Link>
          ) : (
            <div key={k.key} className="h-full">{card}</div>
          );
        })}
      </div>
    </section>
  );
}
