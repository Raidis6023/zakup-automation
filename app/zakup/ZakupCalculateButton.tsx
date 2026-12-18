"use client";

import { useActionState, useEffect } from "react";
import { track } from "@/lib/usage/client";
import {
  runChinaCalculation,
  type ChinaCalculationSubmitState,
} from "../actions";

const initialState: ChinaCalculationSubmitState = {
  ok: null,
  message: "",
};

export default function ZakupCalculateButton() {
  const [state, formAction, pending] = useActionState(
    runChinaCalculation,
    initialState,
  );
  useEffect(() => {
    if (state.ok === false) track("proc.demand", "calculate", "error", { entry:"manual",reason:"data" });
  }, [state]);

  return (
    <form action={formAction} className="zakup-calculate-form">
      <button
        type="submit"
        className="primary-button"
        data-usage="proc.demand"
        disabled={pending}
        aria-disabled={pending}
      >
        {pending ? "Считаем потребность и объём…" : "Рассчитать потребность"}
      </button>
      {state.ok === false ? (
        <div role="alert" className="zakup-calculate-message zakup-calculate-message--error">
          {state.message}
        </div>
      ) : null}
    </form>
  );
}
