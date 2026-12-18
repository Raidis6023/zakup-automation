import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { readProcurementAccess } from "@/lib/procurement/access";
import ButtonLink from "@/app/ui/ButtonLink";
import PageHeader from "@/app/ui/PageHeader";
import ProcurementDraftStart from "./ProcurementDraftStart";
import DeleteDraft from "./DeleteDraft";
import "../procurement-workspace.css";

export const dynamic = "force-dynamic";

const formatDate = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Krasnoyarsk", dateStyle: "short", timeStyle: "short",
});

export default async function ProcurementOrderPage() {
  const access = await readProcurementAccess();
  if (!access) redirect("/login");

  const { data: drafts, error } = await createAdminClient().from("ved_orders")
    .select("id,created_at,order_number,first_sent_to_ved_at")
    .eq("created_by_user_id", access.user.id)
    .eq("preparation_department", "procurement").eq("workflow_status", "draft")
    .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(100);

  return <main className="page procurement-workspace procurement-order-page"><div className="container">
    <PageHeader title="Сформировать заказ" actions={access.canEdit ? <ProcurementDraftStart /> : undefined} />
    <section className="section procurement-panel">
      <div className="procurement-toolbar">
        <h2>Мои черновики</h2>
        <ButtonLink href="/zakup" variant="secondary">К расчёту потребности</ButtonLink>
      </div>
      {error ? <p role="alert">Не удалось загрузить черновики.</p> :
        drafts?.length ? <div className="procurement-scroll workspace-scrollport" tabIndex={0} role="region" aria-label="Мои черновики">
          <table className="procurement-table">
            <thead><tr><th>Заказ</th><th>Создан</th><th>Действие</th></tr></thead>
            <tbody>{drafts.map(draft => <tr key={draft.id}>
              <td>{draft.order_number || "Заказ в Китай"}</td>
              <td>{formatDate.format(new Date(draft.created_at))}</td>
              <td><div className="procurement-draft-actions">
                <ButtonLink href={"/zakup/order/" + draft.id} variant="secondary">Открыть</ButtonLink>
                {access.canEdit && !draft.first_sent_to_ved_at && <DeleteDraft id={draft.id}
                  label={draft.order_number || "Заказ в Китай от " + formatDate.format(new Date(draft.created_at))} />}
              </div></td>
            </tr>)}</tbody>
          </table>
        </div> : <p>Черновиков пока нет.</p>}
    </section>
  </div></main>;
}
