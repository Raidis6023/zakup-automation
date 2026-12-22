"use client";

import { useEffect, useRef, useState } from "react";
import Button from "../ui/Button";
import { testPing } from "./alerts";
import s from "./sandbox.module.css";

export default function TestAlerts({admins}:{admins:{value:string;label:string}[]}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [recipient,select] = useState("self");
  const [notice,show] = useState("");
  const [busy,setBusy] = useState(false);
  const received = "Песочница · Тестовое уведомление получено";

  useEffect(()=>{
    if (!admins.length) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        if (!document.hidden && await testPing() && active) show(received);
      } catch { /* Check again when the connection returns. */ }
      if (active) timer = setTimeout(poll,30_000);
    };
    void poll();
    return () => {active=false;clearTimeout(timer)};
  },[admins.length]);

  async function send() {
    setBusy(true);
    try {
      if (recipient === "self") show(received);
      else show(await testPing(recipient) ? "Тест отправлен. Получатель увидит его в песочнице в течение 5 минут." : "Администратор недоступен.");
    } catch {show("Не удалось подтвердить отправку.")}
    finally {dialog.current?.close();setBusy(false)}
  }
  return <>
    <button className={s.reset} title="Тестовые уведомления" aria-label="Тестовые уведомления"
      onClick={()=>dialog.current?.showModal()}>
      <svg width="18" height="18" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
        <path d="M5 10a7 7 0 0 1 14 0q0 5 3 7H2q3-2 3-7ZM10 20q2 3 4 0"/>
      </svg>
    </button>
    <dialog ref={dialog} className={s.dialog} aria-label="Тестовые уведомления">
      <strong>Тестовые уведомления</strong>
      <p>Тест появится только в песочнице. У получателя есть 5 минут, чтобы открыть её.</p>
      <fieldset>
        <legend>Получатель</legend>
        {[{value:"self",label:"Себе"},...admins].map(({value,label})=>
          <label key={value}><input type="radio" name="recipient" checked={recipient===value}
            onChange={()=>select(value)}/>{label}</label>)}
      </fieldset>
      <div>
        <Button variant="secondary" onClick={()=>dialog.current?.close()}>Отмена</Button>
        <Button variant="primary" disabled={busy} onClick={send}>Отправить тест</Button>
      </div>
    </dialog>
    {notice && <div className={s.notice} role="status">{notice}
      <button className={s.reset} aria-label="Закрыть уведомление" onClick={()=>show("")}>×</button>
    </div>}
  </>;
}
