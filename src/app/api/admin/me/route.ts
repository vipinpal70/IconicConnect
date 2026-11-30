import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/src/db';
import { profiles } from '@/src/db/schema/profile';
import { getEmail } from '@/src/lib/auth/auth-service';
import { createClient } from '@/src/lib/auth/server';
import { eq } from 'drizzle-orm';

export async function GET() {
  try {
    const supabase = await createClient();
    const { data: { user }, error } = await supabase.auth.getUser();

    if (error || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const results = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1);
    const profile = results[0];

    if (!profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
    }

    // Email lives in `users`, not `profiles`.
    return NextResponse.json({ ...profile, email: await getEmail(profile.id) });
  } catch (error) {
    console.error('[api/admin/me] Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
