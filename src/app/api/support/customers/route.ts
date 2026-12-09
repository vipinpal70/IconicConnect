import { NextResponse } from 'next/server'
import { supportCustomers } from '@/src/lib/support/agent-tools'
import { errorResponse, requireSupportActor } from '@/src/lib/support/http'

/** GET: labs and milling centres an agent can start a conversation with (agents only). */
export async function GET() {
  try {
    const { actor } = await requireSupportActor()
    return NextResponse.json(await supportCustomers(actor))
  } catch (error) {
    return errorResponse(error)
  }
}
