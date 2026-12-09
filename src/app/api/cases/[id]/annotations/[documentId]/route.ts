import { NextRequest } from 'next/server'
import { PUT as saveCaseAnnotations } from '../route'

/** PUT /api/cases/:id/annotations/:documentId: kept for older clients; saves the case's one document. */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string; documentId: string }> }) {
  const { id } = await params
  return saveCaseAnnotations(req, { params: Promise.resolve({ id }) })
}
