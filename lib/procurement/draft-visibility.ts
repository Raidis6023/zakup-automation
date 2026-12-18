// PostgREST OR filter. Only hide cancelled, never-sent procurement drafts.
// Imported orders and cancellations after handoff remain in VED history.
export const visibleVedOrders = [
  "workflow_status.neq.cancelled",
  "workflow_status.is.null",
  "preparation_department.neq.procurement",
  "preparation_department.is.null",
  "first_sent_to_ved_at.not.is.null",
  "created_by_user_id.is.null",
  'created_by_name.eq."Импорт внешних заказов"',
].join(",");

export const visibleVedOrdersQuery = "&or=(" + encodeURIComponent(visibleVedOrders) + ")";
