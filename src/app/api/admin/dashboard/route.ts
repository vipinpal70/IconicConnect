import { users } from '@/src/db/schema/profile'
import { NextRequest, NextResponse } from "next/server";
import { getEmails } from '@/src/lib/auth/auth-service'
import { db } from "@/src/db";
import { cases } from "@/src/db/schema/case";
import { profiles } from "@/src/db/schema/profile";
import { activityLogs } from "@/src/db/schema/activity-log";
import { createClient } from "@/src/lib/auth/server";
import { eq, inArray, and, count, desc, gte } from "drizzle-orm";
import { parseDashboardRange, periodCacheSuffix } from "@/src/lib/dashboard-range";
import { isValidRoleForType } from "@/src/lib/auth/role";

import { formatActivityLabel } from "@/src/lib/activity-log";
import { getCachedData, setCachedData } from "@/src/lib/redis-cache";
import { getDashboardKpis } from "@/src/lib/dashboard-kpis";
import { DESIGNER_WORKLOAD_STATUSES } from "@/src/lib/case-status-groups";

export async function GET(req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const profileResult = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, user.id))
      .limit(1);
    const profile = profileResult[0];

    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }

    if (!isValidRoleForType("admin_portal", profile.role)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    // ?range=&tz= period (default today). KPIs: open cases per group right now, plus the period's results
    // (fix-dashboard-kpi-plan.md §7.2). Recent activity covers cases updated in the period; designer workload
    // is each designer's open design work right now.
    const period = parseDashboardRange(req.nextUrl.searchParams);
    if (!period) {
      return NextResponse.json({ error: "Invalid range" }, { status: 400 });
    }

    // Keyed per period (dashboard-changes-implement-plan.md). v5: counts became { now, period } and the workload
    // stopped following the period, so v4 entries (old shape) are never read again.
    const cacheKey = `dashboard:admin:v5:${periodCacheSuffix(period)}`;
    const cachedData = await getCachedData<any>(cacheKey);
    if (cachedData) {
      return NextResponse.json(cachedData);
    }

    // 1. KPI counts over every case (the ops dashboard's "All cases" shows the same numbers)
    const [kpis, [activeClientsRow]] = await Promise.all([
      getDashboardKpis(period),
      db
        .select({ value: count() })
        .from(profiles)
        .where(eq(profiles.role, "client")),
    ]);

    // 2. Fetch Recent Cases (with Client and Designer information)
    const recentCasesResult = await db
      .select({
        id: cases.id,
        caseNumber: cases.caseNumber,
        category: cases.category,
        subTypeData: cases.subTypeData,
        status: cases.status,
        updatedAt: cases.updatedAt,
        designerId: cases.designerId,
        clientLabName: profiles.labName,
        clientFullName: profiles.fullName,
        clientEmail: users.email,
      })
      .from(cases)
      .leftJoin(profiles, eq(cases.clientId, profiles.id))
      .leftJoin(users, eq(users.id, profiles.id))
      .where(gte(cases.updatedAt, period.from))
      .orderBy(desc(cases.updatedAt))
      .limit(10);

    const designerIds = Array.from(new Set(recentCasesResult.map((c) => c.designerId).filter(Boolean))) as string[];
    const designersMap = new Map<string, string>();
    if (designerIds.length > 0) {
      const designersProfiles = await db
        .select()
        .from(profiles)
        .where(inArray(profiles.id, designerIds));
      const designerEmails = await getEmails(designerIds);
      designersProfiles.forEach((p) => {
        designersMap.set(p.id, p.fullName || (designerEmails.get(p.id) ?? '').split("@")[0]);
      });
    }

    const recentCases = recentCasesResult.map((c) => {
      // Extract details from subTypeData
      let restoration = "";
      const data = (c.subTypeData as Record<string, any>) || {};
      
      if (c.category === "Crown & Bridges" || c.category === "Crown & Bridge") {
        restoration = data.caseType || "Zirconia Crown";
      } else if (c.category === "Denture" || c.category === "Dentures") {
        restoration = data.caseType1 ? `${data.caseType1} (${data.caseType2 || ""})` : "Denture";
      } else if (c.category === "Appliances") {
        restoration = data.caseType1 || "Night Guard";
      } else if (c.category === "Implant" || c.category === "Implants") {
        restoration = data.caseType1 ? `${data.caseType1} (${data.caseType2 || ""})` : "Implant";
      } else {
        restoration = data.caseType || data.caseType1 || "Custom Restoration";
      }

      const clientLabel = c.clientLabName || c.clientFullName || c.clientEmail || "Client";
      const designerLabel = c.designerId ? (designersMap.get(c.designerId) || "unallocated") : "unallocated";

      return {
        id: c.id,
        caseNumber: c.caseNumber,
        clientName: clientLabel,
        category: c.category || "General",
        restoration,
        designer: designerLabel,
        status: c.status,
      };
    });

    // 3. Designer Workload: every designer, with the design work they have open right now (Q5). Cancelled,
    // rejected, on-hold and finished cases are not load.
    const designerLoadResult = await db
      .select({
        id: profiles.id,
        fullName: profiles.fullName,
        email: users.email,
        load: count(cases.id)
      })
      .from(profiles).innerJoin(users, eq(users.id, profiles.id))
      .leftJoin(
        cases,
        and(
          eq(cases.designerId, profiles.id),
          inArray(cases.status, [...DESIGNER_WORKLOAD_STATUSES]),
        )
      )
      .where(eq(profiles.role, "designer"))
      .groupBy(profiles.id, profiles.fullName, users.email)
      .orderBy(desc(count(cases.id)));

    // 4. Fetch 6 most recently created clients
    const recentClientsResult = await db
      .select({
        id: profiles.id,
        labName: profiles.labName,
        fullName: profiles.fullName,
        email: users.email,
        status: profiles.status,
        plan: profiles.plan,
        city: profiles.city,
        state: profiles.state,
        country: profiles.country,
        onBoardedAt: profiles.onBoardedAt,
        createdAt: profiles.createdAt,
      })
      .from(profiles)
      .innerJoin(users, eq(users.id, profiles.id))
      .where(eq(profiles.role, "client"))
      .orderBy(desc(profiles.createdAt))
      .limit(6);

    const dashboardResponse = {
      range: period.range,
      // Start of the period, for the cards' links to the case list
      from: period.from.toISOString(),
      kpis,
      activeClients: activeClientsRow?.value || 0,
      recentActivities: recentCases,
      designerLoad: designerLoadResult.map((d) => ({
        name: d.fullName || d.email.split("@")[0],
        load: Number(d.load),
      })),
      recentClients: recentClientsResult.map((c) => ({
        id: c.id,
        name: c.labName || c.fullName || c.email,
        status: c.status,
        plan: c.plan,
        location: [c.city, c.state, c.country].filter(Boolean).join(", ") || null,
        onBoardedAt: c.onBoardedAt,
        createdAt: c.createdAt,
      })),
    };

    await setCachedData(cacheKey, dashboardResponse, 3600);

    return NextResponse.json(dashboardResponse);
  } catch (error: unknown) {
    console.error("Admin dashboard fetch error:", error);
    const message = error instanceof Error ? error.message : "Internal Server Error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
