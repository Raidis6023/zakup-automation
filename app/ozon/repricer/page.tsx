import { marketLevel } from "@/lib/workspace/policy";
import {workScope} from "@/lib/workspace/server";
import { redirect } from "next/navigation";
import PageHeader from "../../ui/PageHeader";
import { createClient } from "@/lib/supabase/server";
import { pilotOffers } from "@/lib/ozon/repricer-pilot";
import RepricerPilot from "./RepricerPilot";
import "../ozon-reference.css";

export default async function OzonRepricerPage() {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) redirect("/login");

  const { data, error } = await session.rpc("app_get_my_profile");
  const profile = Array.isArray(data) ? data[0] : data;
  const canRun = !error && Boolean(profile) && marketLevel(await workScope(),"ozon","repricer")===1;

  return (
    <main className="page workspace-ui"><div className="container">
      <PageHeader variant="ozon" title="Репрайсер" showThemeToggle={false}
        description="Москва · цена с Ozon Картой"
      />
      <RepricerPilot canRun={canRun} offers={pilotOffers} />
    </div></main>
  );
}
