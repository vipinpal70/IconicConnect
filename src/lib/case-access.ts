import { NextResponse } from 'next/server'
import { isDesignReleasedToLab, isMilled } from './case-rules'
import type { CaseTimelineEvent } from '@/src/db/schema/case'
import type { Profile } from '@/src/db/schema/profile'

/**
 * Milling-centre accounts are third-party partners who must not see the lab, its notes or its images. They read
 * a case through /api/milling/cases/[id] only; the lab and staff routes answer 404, so case ids can't be probed.
 */
export function denyMillingPortal(profile: Pick<Profile, 'userType'>): NextResponse | null {
  return profile.userType === 'milling_portal' ? NextResponse.json({ error: 'Case not found' }, { status: 404 }) : null
}

/**
 * Server-side version of the client timeline view: drops events hidden from the lab and swaps in the
 * client-facing label. Previously only the UI did this, so the raw API response exposed milling
 * terminology and internal audit events to clients.
 */
export function timelineForClient(timeline: unknown): CaseTimelineEvent[] {
  if (!Array.isArray(timeline)) return []
  return (timeline as CaseTimelineEvent[])
    .filter((e) => !e.clientHidden)
    .map(({ clientLabel, clientActor, clientHidden: _ch, ...e }) => ({
      ...e, label: clientLabel ?? e.label, actor: clientActor ?? e.actor,
    }))
}

/**
 * What a lab must not see of its own case: when Iconic staff downloaded its files (it does see ITS own download
 * flag), that a centre works on it, why it was remade, and the design of a milled case before delivery.
 */
export function stripStaffOnlyCaseFields<T extends Record<string, unknown>>(row: T, role: string): T {
  if (!isLabRole(role)) return row
  const {
    internalFilesDownloadedAt: _internal, internalFilesDownloadedBy: _by, clientOutputDownloadedBy: _cby,
    designSource: _source, approvalChecklist: _checklist, remakeReason: _remake, ...rest
  } = row as Record<string, unknown>
  if (isMilled(rest.serviceType as string) && !isDesignReleasedToLab(rest.serviceType as string, String(rest.status))) {
    for (const field of ['outputFile', 'previewFile', 'outputNote']) if (field in rest) rest[field] = null
  }
  return rest as T
}

export const isLabRole = (role: string) => role === 'client' || role === 'subuser'
