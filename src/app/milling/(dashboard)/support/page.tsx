import { Suspense } from 'react'
import { SupportWorkspace } from '@/src/components/support/SupportWorkspace'

/** Milling centre support: the centre's conversations with the support team (support-system.md §9). */
export default function MillingSupportPage() {
  return (
    <Suspense fallback={null}>
      <SupportWorkspace mode="customer" />
    </Suspense>
  )
}
