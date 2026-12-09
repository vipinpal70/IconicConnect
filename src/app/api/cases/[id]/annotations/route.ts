import { NextRequest, NextResponse } from 'next/server'
import {
  annotationAccess,
  loadAnnotationDocument,
  parseSaveBody,
  saveAnnotationDocument,
} from '@/src/lib/annotations'

/** GET /api/cases/:id/annotations: the latest saved annotation document (null before the first save). */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  try {
    const access = await annotationAccess(id)
    if ('response' in access) return access.response
    return NextResponse.json(await loadAnnotationDocument(id))
  } catch (error) {
    console.error('Failed to load annotations:', error)
    return NextResponse.json({ error: 'Failed to load annotations' }, { status: 500 })
  }
}

/** PUT /api/cases/:id/annotations: explicit save; 409 when someone else saved since expectedRevision. */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return saveRoute(req, (await params).id)
}

/** POST /api/cases/:id/annotations: same as PUT. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return saveRoute(req, (await params).id)
}

async function saveRoute(req: NextRequest, id: string) {
  try {
    const access = await annotationAccess(id)
    if ('response' in access) return access.response

    const input = parseSaveBody(await req.json().catch(() => null))
    if ('response' in input) return input.response

    const result = await saveAnnotationDocument(id, access.userId, input)
    if (result.conflict) {
      return NextResponse.json(
        {
          error: 'Revision conflict: This document was modified by another user or session.',
          conflict: true,
          currentRevision: result.currentRevision,
        },
        { status: 409 },
      )
    }
    return NextResponse.json({ success: true, documentId: result.documentId, revision: result.revision, savedAt: result.savedAt })
  } catch (error) {
    console.error('Save annotations error:', error)
    return NextResponse.json({ error: 'Failed to save annotations' }, { status: 500 })
  }
}
