import type { CaseStatus, ServiceType } from './case-status-mapping'

/** Rules of the three workflows that both the server and the pages follow (final-plan.md §2). */

export const isMilled = (serviceType: string | null | undefined) =>
  serviceType === 'design_milling' || serviceType === 'milling_only'

/** A lab gets the design of a Design Only case for its review, and that of a milled case after delivery. */
export function isDesignReleasedToLab(serviceType: string | null | undefined, status: string): boolean {
  return isMilled(serviceType) ? status === 'delivered' : ['submitted_to_client', 'approved', 'delivered'].includes(status)
}

type BillableCase = { serviceType?: string | null; status: string; chargePercent?: number | null }

/** Share of the price to bill, 0 to 1. A cancelled case is only billed when Admin set a charge. */
export function chargeShare(c: BillableCase): number {
  return (c.chargePercent ?? (c.status === 'cancelled' ? 0 : 100)) / 100
}

export function isBillable(c: BillableCase): boolean {
  if (c.status === 'cancelled') return chargeShare(c) > 0
  return isMilled(c.serviceType) ? c.status === 'delivered' : c.status === 'approved' || c.status === 'delivered'
}

// Milling steps, in order. A centre moves one step at a time.
const MILLING_STEPS = ['ready_for_milling', 'milling_in_progress', 'milling_qc', 'dispatched', 'delivered'] as const
export type MillingStep = (typeof MILLING_STEPS)[number]

export function nextMillingStep(current: string | null | undefined): MillingStep | null {
  const i = MILLING_STEPS.indexOf(current as MillingStep)
  return i === -1 ? null : (MILLING_STEPS[i + 1] ?? null)
}

export const isInProduction = (status: string) => (MILLING_STEPS as readonly string[]).includes(status)

/** Cancelling from here on asks Admin for a charge. */
export const hasMillingStarted = (status: string) => ['milling_in_progress', 'milling_qc', 'dispatched'].includes(status)

/** Who may give a case to a milling centre at this point, and what is missing if nobody. */
export function checkMillingAssignment(
  c: { serviceType: ServiceType; status: CaseStatus; qcComplete: boolean },
  role: string,
  reason: string,
): string | null {
  if (c.serviceType === 'design_only') return 'Design Only cases are not milled'
  if (c.status === 'milling_in_progress' || c.status === 'milling_qc') {
    if (role !== 'admin') return 'Milling has started. Only an admin can move this case to another centre'
    return reason.trim() ? null : 'Please give a reason for moving this case after milling has started'
  }
  if (c.status === 'ready_for_milling') return null
  if (c.serviceType === 'milling_only') {
    return c.status === 'scan_verified' ? null : 'Validate the file before assigning a milling centre'
  }
  if (c.status !== 'internal_qc' || !c.qcComplete) return 'Complete the QC checklist before assigning a milling centre'
  return null
}
