"use server";

import { revalidatePath } from "next/cache";
import { requireSandboxAdmin } from "@/lib/sandbox/access";
import { editableRole, rulesFor, validPermissions } from "@/lib/workspace/policy";

export async function savePermissions(role:unknown, revision:number, permissions:unknown) {
  const {db,userId,senior}=await requireSandboxAdmin();
  if(!senior) return "Изменять доступ может только старший администратор.";
  if(!editableRole(role) || !Number.isSafeInteger(revision) || revision<0 || !validPermissions(role,permissions))
    return "Проверьте роль и уровни доступа.";
  const overrides=Object.fromEntries(rulesFor(role)
    .filter(rule=>permissions[rule.key]!==undefined && permissions[rule.key]!==rule.initial)
    .map(rule=>[rule.key,permissions[rule.key]]));
  const {error}=await db.rpc("work_role_save",{
    p_actor:userId,p_role:role,p_revision:revision,p_permissions:overrides,
  });
  if(error) return error.message.includes("stale policy")
    ? "Роль уже изменили. Обновите страницу, чтобы увидеть новую версию."
    : "Не удалось сохранить права. Проверьте доступ и повторите попытку.";
  revalidatePath("/", "layout");
  return null;
}
