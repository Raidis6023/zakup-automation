import { getServerSupabaseFetch } from "./server-fetch";
import { getSupabaseServerSecretKey } from "./server-credentials";
import {
  createClient as createSupabaseClient,
} from "@supabase/supabase-js";


function getAdminSupabaseConfig() {

  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL;


  const supabaseSecretKey =
    getSupabaseServerSecretKey();


  if (!supabaseUrl) {

    throw new Error(
      "Не найдена переменная NEXT_PUBLIC_SUPABASE_URL"
    );

  }


   return {
    supabaseUrl,
    supabaseSecretKey,
  };

}


export function createAdminClient(actorId?:string) {

  const {
    supabaseUrl,
    supabaseSecretKey,
  } =
    getAdminSupabaseConfig();


  return createSupabaseClient(
    supabaseUrl,
    supabaseSecretKey,
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
      global: { fetch: getServerSupabaseFetch(), ...(actorId ? {headers:{"x-work-actor":actorId}} : {}) },
    }
  );

}
