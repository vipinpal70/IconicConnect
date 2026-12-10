import { NextRequest, NextResponse } from "next/server"
import { desc, eq } from "drizzle-orm"
import { db } from "@/src/db"
import { profiles, subUsers } from "@/src/db/schema/profile"
import { preferenceForms } from "@/src/db/schema/preference-form"
import { createClient } from "@/src/lib/supabase/server"
import { clonePreferenceFormPayload, type PreferenceFormPayload } from "@/src/lib/preference-forms"
import { createSystemDefaultPreferenceForm } from "@/src/lib/preference-forms-server"
import { logActivity } from "@/src/lib/activity-log"

async function getRequestContext(clientId?: string | null) {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()

  if (authError || !user) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) }
  }

  const [profile] = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1)

  if (!profile) {
    return { error: NextResponse.json({ error: "Profile not found" }, { status: 404 }) }
  }

  const isAdmin = profile.role === "admin"

  if (profile.role === "subuser") {
    const [subUserRecord] = await db.select().from(subUsers).where(eq(subUsers.id, profile.id)).limit(1)
    if (!subUserRecord) {
      return { error: NextResponse.json({ error: "Sub-user parent client not found" }, { status: 400 }) }
    }
    const parentClientId = subUserRecord.clientId
    const resolvedClientId = clientId || parentClientId
    if (!isAdmin && resolvedClientId !== parentClientId) {
      return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) }
    }
    return { profile, isAdmin, resolvedClientId, ownerClientId: parentClientId }
  }

  const resolvedClientId = clientId || profile.id
  if (!isAdmin && resolvedClientId !== profile.id) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) }
  }

  return { profile, isAdmin, resolvedClientId, ownerClientId: profile.id }
}

export async function GET(req: NextRequest) {
  try {
    const clientId = req.nextUrl.searchParams.get("clientId")
    const context = await getRequestContext(clientId)

    if ("error" in context) {
      return context.error
    }

    let forms = await db
      .select()
      .from(preferenceForms)
      .where(eq(preferenceForms.clientId, context.resolvedClientId))
      .orderBy(desc(preferenceForms.createdAt))

    // A lab approved before default forms existed gets its default on first visit.
    if (forms.length === 0) {
      const [clientProfile] = await db
        .select({ role: profiles.role, status: profiles.status })
        .from(profiles)
        .where(eq(profiles.id, context.resolvedClientId))
        .limit(1)

      if (clientProfile?.role === "client" && clientProfile.status === "active") {
        await createSystemDefaultPreferenceForm(context.resolvedClientId, context.profile.id).catch((err) =>
          console.error("[api/preference-forms GET lazy default]", err)
        )
        forms = await db
          .select()
          .from(preferenceForms)
          .where(eq(preferenceForms.clientId, context.resolvedClientId))
          .orderBy(desc(preferenceForms.createdAt))
      }
    }

    return NextResponse.json({ data: forms })
  } catch (error) {
    console.error("[api/preference-forms GET]", error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Internal Server Error" },
      { status: 500 }
    )
  }
}

export async function POST(req: NextRequest) {
  try {
    const context = await getRequestContext()

    if ("error" in context) {
      return context.error
    }

    const body = (await req.json().catch(() => ({}))) as {
      formName?: string
      payload?: Partial<PreferenceFormPayload>
    }

    const formName = body.formName?.trim()
    if (!formName) {
      return NextResponse.json({ error: "Form name is required" }, { status: 400 })
    }

    const payload = clonePreferenceFormPayload(body.payload)

    const inserted = await db
      .insert(preferenceForms)
      .values({
        id: crypto.randomUUID(),
        clientId: context.ownerClientId,
        formName,
        payload,
        createdBy: context.profile.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning()

    await logActivity({
      actor: context.profile,
      action: 'preference_form.created',
      details: { formId: inserted[0].id, formName, clientId: context.ownerClientId },
    }).catch((err) => console.error('[preference_form.created logActivity]', err))

    return NextResponse.json({ data: inserted[0] }, { status: 201 })
  } catch (error) {
    console.error("[api/preference-forms POST]", error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Internal Server Error" },
      { status: 500 }
    )
  }
}
