import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import PageHeader from "../../ui/PageHeader";
import SettingsNavigation from "../SettingsNavigation";
import ChatBackgroundSettings from "./ChatBackgroundSettings";

export default async function ChatBackgroundPage() {
  const client = await createClient();
  const { data } = await client.auth.getClaims();
  const userId = data?.claims.sub;
  if (!userId) redirect("/login");

  return (
    <main className="page">
      <PageHeader title="Фон чата" />
      <SettingsNavigation current="chat" />
      <ChatBackgroundSettings userId={userId} />
    </main>
  );
}
