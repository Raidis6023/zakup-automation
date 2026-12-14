const statusStyles: Partial<Record<string, string>> = {
  sent_to_ved: "ved-status--waiting",
  ved_in_work: "ved-status--work",
  returned_for_edit: "ved-status--returned",
  production_confirmed: "ved-status--production",
  in_transit: "ved-status--transit",
  arrived: "ved-status--arrived",
  rejected: "ved-status--rejected",
  cancelled: "ved-status--rejected",
};

export function workflowStatusClass(status: string | null | undefined) {
  return status && Object.hasOwn(statusStyles, status) ? statusStyles[status] : "ved-status--default";
}
