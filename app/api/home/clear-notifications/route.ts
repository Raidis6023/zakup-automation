import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";

export async function POST(request: Request) {
  const session = await createClient();
  const {data, error} = await session.auth.getClaims();
  const user = data?.claims?.sub;
  if (error || !user) return NextResponse.json({ok: false}, {status: 401});
  return NextResponse.json({ok:false},{status:410});
}
