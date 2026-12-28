import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { readProcurementAccess } from "@/lib/procurement/access";
import ButtonLink from "@/app/ui/ButtonLink";
import PageHeader from "@/app/ui/PageHeader";
import ProcurementDraftStart from "./ProcurementDraftStart";
import DraftTitle from "./DraftTitle";
import { vehicles, payloadKg, payloadLimit, cargoWarning } from "@/lib/procurement/china-plan";
import DeleteDraft from "./DeleteDraft";
import "../procurement-workspace.css";

export const dynamic = "force-dynamic";

const formatDate = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Krasnoyarsk", dateStyle: "short", timeStyle: "short",
});

const amount = (value: number | null, digits: number, unit: string) => value==null
  ? "Нет данных" : Number(value).toLocaleString("ru-RU",{maximumFractionDigits:digits})+" "+unit;

export default async function ProcurementOrderPage() {
  const access = await readProcurementAccess();
  if (!access) redirect("/login");

  const { data: drafts, error } = await createAdminClient().from("ved_draft_overview")
    .select("*")
    .eq("created_by_user_id", access.user.id)
    .order("workflow_status", {ascending:false}).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(100);

  return <main className="page procurement-workspace procurement-order-page"><div className="container">
    <PageHeader title="Сформировать заказ" actions={access.canEdit ? <ProcurementDraftStart /> : undefined} />
    <section className="section procurement-panel">
      <div className="procurement-toolbar">
        <h2>Мои черновики</h2>
        <ButtonLink href="/zakup" variant="secondary">К расчёту потребности</ButtonLink>
      </div>
      {error ? <p role="alert">Не удалось загрузить черновики.</p> :
        drafts?.length ? <div className="procurement-scroll workspace-scrollport" tabIndex={0} role="region" aria-label="Мои черновики">
          <table className="procurement-table procurement-drafts">
            <thead><tr><th>Черновик</th><th>Создан · автор</th><th>Транспорт · объём</th><th>Вес</th>
              <th>Стоимость товаров</th><th>Готово позиций</th><th>Действия</th></tr></thead>
            <tbody>{drafts.map(draft => {
              const vehicle = vehicles.find(v=>v.id===(draft.china_plan_vehicle??draft.transport_variant));
              const capacity = draft.selected_capacity_m3 ?? vehicle?.capacity;
              const transport = vehicle?.label ?? (draft.transport_mode==="container"?"Контейнер":draft.transport_mode==="truck"?"Фура":"Не выбран");
              return <tr key={draft.id}>
              <td><strong>{draft.draft_number}</strong>{draft.order_number && <small>{draft.order_number}</small>}
                {draft.workflow_status==="returned_for_edit" && <small className="draft-warning">На доработку от ВЭД</small>}
                <DraftTitle id={draft.id} number={draft.draft_number} title={draft.draft_title} editable={access.canEdit}/>
              </td>
              <td>{formatDate.format(new Date(draft.created_at))}<small>{draft.created_by_name || access.displayName}</small></td>
              <td>{transport}<small className={capacity && draft.volume_m3>capacity?"draft-warning":undefined}>
                {draft.volume_m3==null?"Объём не рассчитан":capacity?
                  amount(draft.volume_m3,3,"из "+capacity+" м³"):amount(draft.volume_m3,3,"м³")}
              </small></td>
              <td>{amount(draft.weight_kg,2,"кг")}
                {draft.weight_kg>payloadKg && <small className="draft-warning">{cargoWarning(draft.weight_kg,payloadLimit(vehicle?.id??draft.transport_mode))}</small>}</td>
              <td>{amount(draft.cost_cny,2,"¥")}</td>
              <td>{draft.positions>0?<>{draft.ready_positions} из {draft.positions}
                <progress aria-label={"Готовность "+draft.draft_number} max={draft.positions} value={draft.ready_positions}/></>:"Нет позиций"}</td>
              <td><div className="procurement-draft-actions">
                <ButtonLink href={"/zakup/order/" + draft.id} variant="secondary">Открыть</ButtonLink>
                {access.canEdit && draft.workflow_status==="draft" && !draft.first_sent_to_ved_at && <DeleteDraft id={draft.id}
                  label={[draft.draft_number,draft.draft_title].filter(Boolean).join(" · ")} />}
              </div></td>
            </tr>;})}</tbody>
          </table>
        </div> : <p>Черновиков пока нет.</p>}
    </section>
  </div></main>;
}
