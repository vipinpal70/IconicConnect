import { NextRequest, NextResponse } from 'next/server'
import { annotationAccess, listAnnotationVersions } from '@/src/lib/annotations'

/** GET /api/cases/:id/annotations/versions: the last 30 saved revisions, newest first. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  try {
    const access = await annotationAccess(id)
    if ('response' in access) return access.response
    return NextResponse.json({ success: true, versions: await listAnnotationVersions(id) })
  } catch (error) {
    console.error('Failed to load annotation versions:', error)
    return NextResponse.json({ error: 'Failed to load versions' }, { status: 500 })
  }
}
