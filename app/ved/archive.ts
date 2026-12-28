"use server";

import { level } from "@/lib/workspace/policy";
import { workActor } from "@/lib/workspace/server";

export async function archiveAccess() {
  const actor=await workActor();
  return actor && level(actor.scope,"orders")===2 ? actor.id : null;
}
