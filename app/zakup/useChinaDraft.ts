"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createChinaTransportDraft } from "../actions";
import { track } from "@/lib/usage/client";

type DraftInput = Omit<Parameters<typeof createChinaTransportDraft>[0], "requestId">;

export function useChinaDraft() {
  const router = useRouter();
  const request = useRef<{ key: string; id: string } | null>(null);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function openDraft(input: DraftInput) {
    if (submitting.current) return;
    const key = JSON.stringify(input);
    const attempt = request.current?.key === key ? request.current : { key, id: crypto.randomUUID() };
    request.current = attempt;
    submitting.current = true;
    setError("");

    startTransition(async () => {
      try {
        const result = await createChinaTransportDraft({ ...input, requestId: attempt.id });
        if (result.orderId) {
          router.push("/zakup/order/" + result.orderId);
          return;
        }
        track("proc.draft", "create", "error", {entry:input.runId?"calculation":"manual",reason:"validation"});
        setError(result.error ?? "Не удалось открыть заказ");
      } catch {
        track("proc.draft", "create", "error", {entry:input.runId?"calculation":"manual",reason:"network"});
        setError("Не удалось связаться с сервером. Повторите попытку.");
      }
      submitting.current = false;
    });
  }

  return { openDraft, pending, error };
}
