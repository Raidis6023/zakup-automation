import { Suspense } from "react";
import Drive from "./Drive";

export default function VedSectionPage() {
  return (
    <Suspense fallback={<p role="status">Загрузка документов…</p>}>
      <Drive />
    </Suspense>
  );
}
