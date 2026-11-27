import {NextResponse} from "next/server";
import {createClient} from "@/lib/supabase/server";
import {flushSystemDiagnostics} from "@/lib/server/system-diagnostics";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(){
  const session=await createClient();
  const {data:{user},error}=await session.auth.getUser();
  if(error||!user)return NextResponse.json({ok:false},{status:401});
  const profile=await session.rpc("app_get_my_profile");
  const row=Array.isArray(profile.data)?profile.data[0]:profile.data;
  if(profile.error||!row?.has_admin_access)return NextResponse.json({ok:false},{status:403});
  await flushSystemDiagnostics();
  return NextResponse.json({ok:true},{headers:{"Cache-Control":"no-store"}});
}
