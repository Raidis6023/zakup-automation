import MarketplaceTabs from "../../ui/MarketplaceTabs";
import { redirect } from "next/navigation";
import PageHeader from "../../ui/PageHeader";
import { createClient } from "@/lib/supabase/server";
import { pilotOffers, priceCeiling } from "@/lib/ozon/repricer-pilot";
import RepricerPilot from "./RepricerPilot";
import "../ozon-reference.css";

export default async function OzonRepricerPage() {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) redirect("/login");

  const { data, error } = await session.rpc("app_get_my_profile");
  const profile = Array.isArray(data) ? data[0] : data;
  const canRun = !error && Boolean(profile?.has_admin_access);

  return (
    <div className="container">
      <PageHeader variant="ozon" title="Репрайсер"
        description="ХоумУют · Москва · цена с Ozon Картой"
      />
      <MarketplaceTabs market="ozon" active="repricer" />
      <RepricerPilot canRun={canRun} offers={pilotOffers} ceiling={priceCeiling} />
    </div>
  );
}
