import { getRequestUser } from '@/src/lib/auth/request-user'
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/src/db";
import { cases } from "@/src/db/schema/case";
import { profiles } from "@/src/db/schema/profile";
import { activityLogs } from "@/src/db/schema/activity-log";
import { eq, notInArray, desc, and, isNotNull, gte, sql } from "drizzle-orm";
import { formatActivityLabel, getClientTimelineOverride } from "@/src/lib/activity-log";
import { getCachedData, setCachedData } from "@/src/lib/redis-cache";
import { parseDashboardRange, periodCacheSuffix, volumeSeries } from "@/src/lib/dashboard-range";
import { localBucketKey } from "@/src/lib/dashboard-range-sql";

export async function GET(req: NextRequest) {
  try {
    const user = await getRequestUser();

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

    let clientId: string | undefined;

    if (profile.role === "client") {
      clientId = profile.id;
    } else if (profile.role === "subuser") {
      if (!profile.createdBy) {
        return NextResponse.json({ error: "Subuser parent client not found" }, { status: 400 });
      }
      clientId = profile.createdBy;
    } else {
      return NextResponse.json({ error: "Unauthorized role for client dashboard" }, { status: 403 });
    }

    // ?range=&tz= period (default today): counts, volume and breakdown cover cases received in it, average
    // turnaround covers cases delivered in it, the queue and the timeline cover what changed in it.
    const period = parseDashboardRange(req.nextUrl.searchParams);
    if (!period) {
      return NextResponse.json({ error: "Invalid range" }, { status: 400 });
    }

    const cacheKey = `dashboard:client:${clientId}:${periodCacheSuffix(period)}`;
    const cachedData = await getCachedData<any>(cacheKey);
    if (cachedData) {
      return NextResponse.json(cachedData);
    }

    // All aggregation happens in Postgres; the old code pulled every case row (select *) into Node.
    const activeStatuses = [
      "scan_received",
      "scan_verified",
      "scan_not_verified",
      "allocated_to_designer",
      "in_progress",
      "internal_qc",
      "client_feedback"
    ];
    const receivedInPeriod = and(eq(cases.clientId, clientId), gte(cases.createdAt, period.from));

    const [statusRows, categoryRows, volumeRows, queueRows, tatResult, holdAllResult] = await Promise.all([
      db.select({ status: cases.status, n: sql<number>`count(*)::int` })
        .from(cases).where(receivedInPeriod).groupBy(cases.status),
      db.select({ category: cases.category, n: sql<number>`count(*)::int` })
        .from(cases).where(receivedInPeriod).groupBy(cases.category),
      db.select({ key: localBucketKey(cases.createdAt, period), n: sql<number>`count(*)::int` })
        .from(cases)
        .where(receivedInPeriod)
        .groupBy(sql`1`),
      db.select({
          id: cases.id,
          caseNumber: cases.caseNumber,
          category: cases.category,
          subTypeData: cases.subTypeData,
          status: cases.status,
          dueDate: cases.dueDate,
          updatedAt: cases.updatedAt,
        })
        .from(cases)
        .where(and(
          eq(cases.clientId, clientId),
          notInArray(cases.status, ["approved", "delivered"]),
          gte(cases.updatedAt, period.from),
        ))
        .orderBy(desc(cases.updatedAt))
        .limit(10),
      db.select({ avgTat: sql<number>`AVG(${cases.tat})` })
        .from(cases)
        .where(and(eq(cases.clientId, clientId), isNotNull(cases.tat), gte(cases.deliveredTime, period.from))),
      // Every case of this lab on hold now, whatever the period: the hold alert must never hide an older hold.
      db.select({ n: sql<number>`count(*)::int` })
        .from(cases)
        .where(and(eq(cases.clientId, clientId), eq(cases.status, "on_hold"))),
    ]);

    const statusCount = (statuses: string[]) =>
      statusRows.filter((r) => statuses.includes(r.status)).reduce((sum, r) => sum + r.n, 0);
    const activeCount = statusCount(activeStatuses);
    const deliveredCount = statusCount(["approved", "delivered"]);
    const awaitingActionCount = statusCount(["submitted_to_client"]);
    const holdCount = statusCount(["on_hold"]);

    const avgTatMinutes = tatResult[0]?.avgTat ? Number(tatResult[0].avgTat) : null;
    const avgTurnaround = avgTatMinutes !== null ? `${(avgTatMinutes / 1440).toFixed(1)}d` : "0.0d";

    const holdOpenAll = holdAllResult[0]?.n ?? 0;

    // 2. Case volume per hour (today), day (up to 30 days) or week (90 days), in the viewer's time zone
    const volumeTrends = volumeSeries(period, volumeRows);

    // 3. Design Breakdown (Category-wise)
    const categoryCounts: Record<string, number> = {};
    categoryRows.forEach((r) => {
      const cat = r.category || "Other";
      categoryCounts[cat] = (categoryCounts[cat] || 0) + r.n;
    });

    const totalClientCasesCount = categoryRows.reduce((sum, r) => sum + r.n, 0);
    const colors = ["hsl(158,64%,28%)", "hsl(38,92%,50%)", "hsl(200,90%,45%)", "#6366f1", "#f59e0b", "#10b981"];
    const breakdownData = Object.entries(categoryCounts)
      .map(([name, count], index) => ({
        name,
        value: totalClientCasesCount > 0 ? Math.round((count / totalClientCasesCount) * 100) : 0,
        color: colors[index % colors.length],
      }))
      .sort((a, b) => b.value - a.value);

    // 4. Active Design Queue (Top 10 active cases)
    const activeDesignQueue = queueRows
      .map((c) => {
        const data = (c.subTypeData as Record<string, any>) || {};
        let restoration = "";
        if (c.category === "Crown & Bridges" || c.category === "Crown & Bridge") {
          restoration = data.caseType || "Zirconia Crown";
        } else if (c.category === "Denture") {
          restoration = data.caseType1 ? `${data.caseType1} (${data.caseType2 || ""})` : "Denture";
        } else if (c.category === "Appliances") {
          restoration = data.caseType1 || "Night Guard";
        } else if (c.category === "Implant") {
          restoration = data.caseType1 ? `${data.caseType1} (${data.caseType2 || ""})` : "Implant";
        } else {
          restoration = data.caseType || data.caseType1 || "Custom Restoration";
        }

        const patient = data.patientName || data.patientId || `Patient PR-${c.caseNumber?.split("-")[1] || "8821"}`;

        return {
          id: c.id,
          caseNumber: c.caseNumber,
          category: c.category || "General",
          restoration,
          patient,
          status: c.status,
          dueDate: c.dueDate,
          updatedAt: c.updatedAt,
        };
      });

    function getRelativeTime(dateString: string | Date): string {
      const now = new Date();
      const date = new Date(dateString);
      const diffMs = now.getTime() - date.getTime();
      const diffSecs = Math.floor(diffMs / 1000);
      const diffMins = Math.floor(diffSecs / 60);
      const diffHours = Math.floor(diffMins / 60);
      const diffDays = Math.floor(diffHours / 24);

      if (diffSecs < 60) return "Just now";
      if (diffMins < 60) return `${diffMins} minute${diffMins > 1 ? "s" : ""} ago`;
      if (diffHours < 24) return `${diffHours} hour${diffHours > 1 ? "s" : ""} ago`;
      if (diffDays < 30) return `${diffDays} day${diffDays > 1 ? "s" : ""} ago`;

      const diffMonths = Math.floor(diffDays / 30);
      return `${diffMonths} month${diffMonths > 1 ? "s" : ""} ago`;
    }

    // 5. Activity Timeline for this Client's Cases
    let activityTimeline: any[] = [];
    // Not skipped when no case was received in the period: older cases can still have activity in it.
    {
      const logs = await db
        .select({
          id: activityLogs.id,
          caseId: activityLogs.caseId,
          userId: activityLogs.userId,
          userType: activityLogs.userType,
          userRole: activityLogs.userRole,
          action: activityLogs.action,
          details: activityLogs.details,
          actionAt: activityLogs.actionAt,
          caseNumber: cases.caseNumber,
          category: cases.category,
          actorName: profiles.fullName,
        })
        .from(activityLogs)
        .innerJoin(cases, eq(activityLogs.caseId, cases.id))
        .leftJoin(profiles, eq(activityLogs.userId, profiles.id))
        .where(and(eq(cases.clientId, clientId), gte(activityLogs.actionAt, period.from)))
        .orderBy(desc(activityLogs.actionAt))
        // Read extra rows: some are dropped below as staff-only, and the card shows 10.
        .limit(50);

      // Labs only see what the case timeline shows them: activity_logs has no visibility column on this
      // branch, so apply the same rule the timeline applies when it is written (milling steps, staff
      // downloads of the lab's files are hidden; some milling events get lab wording).
      const visibleLogs = logs
        .map((log) => ({
          log,
          override: getClientTimelineOverride(log.action, (typeof log.details === "object" ? log.details : null) as Record<string, unknown> | null),
        }))
        .filter(({ override }) => !override?.clientHidden)
        .slice(0, 10);

      activityTimeline = visibleLogs.map(({ log, override }) => {
        let msg = "";
        const detailsObj = (typeof log.details === "object" ? log.details : null) as any;

        if (override?.clientLabel) {
          msg = log.caseNumber ? `${override.clientLabel} for case ${log.caseNumber}` : override.clientLabel;
        } else if (log.action === "case.created") {
          msg = `New case ${log.caseNumber} submitted`;
        } else if (log.action === "case.updated") {
          const status = detailsObj?.changes?.status || detailsObj?.status;
          if (status === "internal_qc") {
            msg = `Case ${log.caseNumber} moved to Internal QC`;
          } else if (status === "client_feedback") {
            msg = `New feedback received for ${log.caseNumber}`;
          } else if (status === "scan_received") {
            msg = `New case ${log.caseNumber} submitted`;
          } else {
            msg = `Case ${log.caseNumber} updated to ${status?.replace("_", " ")}`;
          }
        } else if (log.action === "invoice.paid") {
          const invNum = detailsObj?.changes?.invoiceNumber || detailsObj?.invoiceNumber || "INV-2024-05";
          msg = `Invoice ${invNum} paid successfully`;
        } else {
          msg = formatActivityLabel(log.action, detailsObj) || log.action;
          if (log.caseNumber) {
            msg += ` for case ${log.caseNumber}`;
          }
        }

        return {
          id: log.id,
          message: msg,
          time: getRelativeTime(log.actionAt),
        };
      });
    }

    const dashboardResponse = {
      range: period.range,
      counts: {
        active: activeCount,
        delivered: deliveredCount,
        awaitingAction: awaitingActionCount,
        holdCount,
        holdOpenAll,
        avgTurnaround,
      },
      volumeTrends,
      breakdownData,
      activeDesignQueue,
      activityTimeline,
    };

    await setCachedData(cacheKey, dashboardResponse, 3600);

    return NextResponse.json(dashboardResponse);
  } catch (error: unknown) {
    console.error("Client dashboard fetch error:", error);
    const message = error instanceof Error ? error.message : "Internal Server Error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
