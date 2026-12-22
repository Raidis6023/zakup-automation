import { Suspense } from "react";
import Drive from "./Drive";
import { published } from "@/lib/sandbox/releases";

export const dynamic = "force-dynamic";
export default async function VedSectionPage() {
  const favoriteMenu = await published("driveFavorites");
  return (
    <Suspense fallback={<p role="status">Загрузка документов…</p>}>
      <Drive favoriteMenu={favoriteMenu} />
    </Suspense>
  );
}
