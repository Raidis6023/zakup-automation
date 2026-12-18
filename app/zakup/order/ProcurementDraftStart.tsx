"use client";

import { useState } from "react";
import { vehicles } from "@/lib/procurement/china-plan";
import Button from "@/app/ui/Button";
import { ChoiceField } from "@/app/ui/WorkspaceDateFields";
import { useChinaDraft } from "../useChinaDraft";

const transportOptions = vehicles.map(({ id, label }) => ({ value: id, label }));

export default function ProcurementDraftStart() {
  const [vehicleId, setVehicleId] = useState<string>(vehicles[0].id);
  const { openDraft, pending, error } = useChinaDraft();

  return (
    <div className="procurement-draft-start">
      <div className="procurement-draft-controls">
        <ChoiceField variant="field" label="Транспорт для нового заказа" value={vehicleId}
          options={transportOptions} onChange={setVehicleId} disabled={pending} />
        <Button data-usage="proc.draft" onClick={() => openDraft({ runId: null, vehicleId, items: [] })} disabled={pending}>
          {pending ? "Открываем черновик…" : "Сформировать заказ"}
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
