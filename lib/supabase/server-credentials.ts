import "server-only";
import { readFileSync } from "node:fs";

/**
 * Prefer the local Docker secret, but support existing environment-based
 * deployments. The secret is never included in NEXT_PUBLIC_* values or logs.
 */
export function getSupabaseServerSecretKey(): string {
  const directKey = process.env.SUPABASE_SECRET_KEY?.trim();
  if (directKey) return directKey;

  const secretFile = process.env.SUPABASE_SECRET_KEY_FILE?.trim();
  if (secretFile) {
    let value: string;
    try {
      value = readFileSync(secretFile, "utf8").trim();
    } catch {
      throw new Error(
        "Не удалось прочитать серверный ключ Supabase. Проверьте Docker secrets и права доступа."
      );
    }
    if (!value) {
      throw new Error("Файл серверного ключа Supabase пуст.");
    }
    return value;
  }

  // Legacy server deployments may still provide the service-role JWT.
  const legacyKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (legacyKey) return legacyKey;

  throw new Error(
    "Не настроен серверный ключ Supabase: SUPABASE_SECRET_KEY или SUPABASE_SECRET_KEY_FILE."
  );
}

/** Direct REST requests must use the private Docker gateway when configured. */
export function getSupabaseServerUrl(): string {
  const url = process.env.SUPABASE_INTERNAL_URL?.trim()
    || process.env.SUPABASE_URL?.trim()
    || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();

  if (!url) {
    throw new Error("Не настроен адрес Supabase для серверных запросов.");
  }
  return url.replace(/\/+$/, "");
}
