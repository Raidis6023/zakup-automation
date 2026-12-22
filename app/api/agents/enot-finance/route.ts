import { financeSession } from "@/lib/yandex/finance-access";
import { NextRequest } from "next/server";
import { createHash } from "node:crypto";

export const runtime="nodejs";
const reply=(value: unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"private, no-store"}});

export async function POST(request: NextRequest) {
  if(request.headers.get("sec-fetch-site")!=="same-origin" ||
    !request.headers.get("content-type")?.startsWith("application/json")) return reply({error:"Откройте форму на сайте."},403);
  const session=await financeSession("ozon",true).catch(()=>null);
  if(!session) return reply({error:"Нужен доступ администратора к финансам."},403);
  if(Number(request.headers.get("content-length"))>2000000)return reply({error:"Пакет превышает 2 МБ."},413);
  const body=await request.json().catch(()=>null);
  if(!body?.data||!Array.isArray(body.data.rates)||!Array.isArray(body.data.links))
    return reply({error:"Нужен пакет ставок и привязок ЕНОТ."},400);
  const fingerprint=createHash("sha256").update(JSON.stringify(body.data)).digest("hex");
  if(body.apply===true && body.preview!==fingerprint) return reply({error:"Повторите предварительную проверку файла."},409);
  const {data,error}=await session.db.rpc("enot_finance_import",{p_actor:session.userId,p_data:body.data,p_apply:body.apply===true});
  if(error)return reply({error:error.message},422);
  return reply({result:data,preview:fingerprint});
}
