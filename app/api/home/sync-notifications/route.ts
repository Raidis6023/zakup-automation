import { NextResponse } from "next/server";
import { createClient as createSessionClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { identity } from "@/lib/notifications/server";
import { marketCards } from "@/lib/notifications/marketplaces";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(){
 const session=await createSessionClient();
 const {data:verified,error:authError}=await session.auth.getClaims();
 if(authError||!verified?.claims?.sub)return NextResponse.json({ok:false,error:"Требуется авторизация"},{status:401});
 if(!(await identity(createAdminClient(),verified.claims.sub)).admin)return NextResponse.json({ok:false},{status:403});
 const notifications=await marketCards();
 return NextResponse.json({ok:true,notifications},{headers:{"Cache-Control":"no-store"}});
}
