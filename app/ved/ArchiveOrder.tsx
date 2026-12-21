"use client";

import { useState, useTransition } from "react";
import Button from "../ui/Button";
import { archiveFromList } from "./archive";

export default function ArchiveOrder({ id, number, status }: {
  id: string; number: string; status: string;
}) {
  const [confirming, confirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const test = number.startsWith("TEST-");
  return <div>
    {!confirming ? <Button type="button" variant="secondary" aria-label={"В архив " + number}
      onClick={() => confirm(true)}>В архив</Button> :
      <div style={{ whiteSpace: "normal", maxWidth: "22rem", minWidth: "12rem" }}>
        <p>{test ? "Убрать тестовый заказ " : "Заказ уже прибыл. Убрать "}{number} из списка и ожидаемых поставок? Остатки не изменятся.</p>
        <Button type="button" disabled={busy} onClick={() => start(async () => {
          setError(await archiveFromList(id, number, status));
        })}>{busy ? "Сохраняем…" : "Подтвердить архивирование"}</Button>
        <Button type="button" variant="secondary" disabled={busy}
          onClick={() => { confirm(false); setError(null); }}>Назад</Button>
        {error && <p role="alert">{error}</p>}
      </div>}
  </div>;
}
