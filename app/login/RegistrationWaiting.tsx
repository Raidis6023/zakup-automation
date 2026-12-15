"use client";

import { useEffect, useState } from "react";
import Button from "../ui/Button";

export default function RegistrationWaiting({ onBack }: { onBack: () => void }) {
  const [status, setStatus] = useState<"pending" | "rejected" | "expired" | "checking">("checking");

  useEffect(() => {
    let mounted = true;
    let busy = false;
    async function check() {
      if (busy) return;
      busy = true;
      try {
        const res = await fetch("/api/registration/status", { cache: "no-store" });
        const data = await res.json();
        if (!mounted) return;
        if (data.status === "approved") {
          window.location.assign("/set-password");
          return;
        }
        if (data.status === "pending") setStatus("pending");
        else if (data.status === "rejected") setStatus("rejected");
        else setStatus("expired");
      } catch {
        if (mounted) setStatus(current => current === "checking" ? "pending" : current);
      } finally { busy = false; }
    }
    void check();
    const timer = window.setInterval(() => void check(), 7000);
    const visible = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", visible);
    return () => {
      mounted = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);

  const waiting = status === "pending" || status === "checking";
  return (
    <div className="registration-status" role="status" aria-live="polite">
      {waiting ? (
        <>
          <div className="registration-status-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v5l3 2" />
            </svg>
          </div>
          <h1>Заявка на рассмотрении</h1>
          <p>Заявка отправлена. Когда администратор назначит рабочую роль, вы автоматически перейдёте к созданию пароля.</p>
          <p className="registration-waiting-hint">Необязательно держать вкладку открытой. Ожидание можно продолжить в этом браузере в течение 30 дней.</p>
        </>
      ) : (
        <>
          <h1>{status === "rejected" ? "Заявка отклонена" : "Срок ожидания истёк"}</h1>
          <p>{status === "rejected"
            ? "Администратор отклонил заявку. Обратитесь к нему за подробностями."
            : "Для продолжения регистрации обратитесь к администратору."}</p>
          <Button variant="secondary" onClick={onBack}>Вернуться ко входу</Button>
        </>
      )}
    </div>
  );
}
