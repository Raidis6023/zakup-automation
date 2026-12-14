import { redirect } from "next/navigation";

export default function LegacyLogisticsPage() {
  redirect("/analytics/reference?tab=logistics");
}
