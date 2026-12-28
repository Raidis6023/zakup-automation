import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import PageHeader from "../../ui/PageHeader";
import SettingsNavigation from "../SettingsNavigation";
import NoticeSettings from "./NoticeSettings";

export default async function NotificationsPage() {
  const client = await createClient();
  const { data } = await client.auth.getClaims();
  const userId = data?.claims.sub;
  if (!userId) redirect("/login");
  return (
    <main className="page">
      <PageHeader title="Уведомления" />
      <SettingsNavigation current="notifications" />
      <NoticeSettings userId={userId} />
    </main>
  );
}
