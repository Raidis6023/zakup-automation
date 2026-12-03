import "server-only";
import {createAdminClient} from "@/lib/supabase/admin";

export const CONTROL_PROTOCOL = 1;
export const CONTROL_ACTION = "scheduler_control_requested";
export const CONTROL_COMMANDS = ["pause", "resume", "start_all"] as const;
export type ControlCommand = typeof CONTROL_COMMANDS[number];
export type SchedulerCommand = {
  id:string;action:ControlCommand;requestedAt:string;acknowledged:boolean;
};

export function commandId(value:unknown):string|null {
  if(typeof value==="number"&&!Number.isSafeInteger(value))return null;
  const text=String(value);
  return /^[1-9]\d{0,19}$/.test(text)?text:null;
}
export function controlCommand(value:unknown):value is ControlCommand {
  return CONTROL_COMMANDS.includes(value as ControlCommand);
}

/** The newest desired state remains readable after acknowledgement and rollover. */
export async function readSchedulerCommand():Promise<{ok:boolean;command:SchedulerCommand|null}> {
  try {
    const r=await createAdminClient().from("app_audit_events")
      .select("id,details,created_at,result")
      .eq("module","system").eq("action",CONTROL_ACTION).eq("object_id","scheduler")
      .order("id",{ascending:false}).limit(1).abortSignal(AbortSignal.timeout(3000)).maybeSingle();
    if(r.error)return {ok:false,command:null};
    if(!r.data)return {ok:true,command:null};
    const id=commandId(r.data.id),details=r.data.details as Record<string,unknown>|null;
    if(!id||!controlCommand(details?.command)||!Number.isFinite(Date.parse(r.data.created_at))||
       !["pending","success"].includes(r.data.result))return {ok:false,command:null};
    return {ok:true,command:{id,action:details.command,requestedAt:r.data.created_at,acknowledged:r.data.result==="success"}};
  } catch {return {ok:false,command:null};}
}
