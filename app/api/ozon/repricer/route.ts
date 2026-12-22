import { marketLevel } from "@/lib/workspace/policy";
import {workScope} from "@/lib/workspace/server";
import { getOzonCredentials } from "@/lib/integrations/secrets";
import { inspectPilotReport, type PilotReport } from "@/lib/ozon/repricer-pilot";
import { busyResponse, exclusiveOperation } from "@/lib/server/operation-guard";
import { noteSellerLimit, OzonRateLimited, reserveSellerSlot } from "@/lib/server/ozon-seller-limits";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const maxDuration = 90;

type MeasureState = {
  pending?: { code: string; requestedAt: number };
  last?: PilotReport;
  retryAt: number;
};
const root = globalThis as typeof globalThis & { ozonRepricerMeasures?: Map<string, MeasureState> };
const measures = root.ozonRepricerMeasures ??= new Map<string, MeasureState>();
const reportCooldown = 120_000;

type ReportResult = {
  code?: string;
  status?: string;
  file?: string;
};

function backoff(state: MeasureState) {
  return Response.json({
    error: "Новый замер временно недоступен. Повторите после окончания паузы.",
    retryAt: new Date(state.retryAt).toISOString(),
    last: state.last,
  }, { status: 429, headers: { "Cache-Control": "private, no-store" } });
}

async function runReport() {
  const started = Date.now();
  let state: MeasureState | undefined;
  const signal = AbortSignal.timeout(65_000);
  try {
    const { sellerClientId, sellerApiKey } = await getOzonCredentials();
    if (!sellerClientId || !sellerApiKey) throw new Error("Подключение Ozon Seller не настроено");

    state = measures.get(sellerClientId) ?? { retryAt: 0 };
    measures.set(sellerClientId, state);
    if (state.retryAt > Date.now()) {
      return backoff(state);
    }

    async function requestReport(path: string, body: object): Promise<ReportResult> {
      await reserveSellerSlot(path);
      const response = await fetch("https://api-seller.ozon.ru" + path, {
        method: "POST",
        headers: {
          "Client-Id": sellerClientId!,
          "Api-Key": sellerApiKey!,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        redirect: "error",
        cache: "no-store",
        signal,
      });
      if (response.status === 429) throw noteSellerLimit(path, response, reportCooldown);
      if (!response.ok) throw new Error("Ozon " + path + " вернул HTTP " + response.status);
      const { result } = await response.json() as { result?: ReportResult };
      if (!result) throw new Error("Ozon вернул пустой результат отчёта");
      return result;
    }

    if (state.pending && started - state.pending.requestedAt > 30 * 60_000) state.pending = undefined;
    if (!state.pending) {
      const { code } = await requestReport("/v1/report/products/create", { visibility: "ALL" });
      if (typeof code !== "string" || !code) throw new Error("Ozon не вернул код отчёта");
      state.pending = { code, requestedAt: started };
    }
    const { code, requestedAt } = state.pending;

    for (let attempt = 0; attempt < 10; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      const { status, file } = await requestReport("/v1/report/info", { code });
      if (status === "failed") {
        state.pending = undefined;
        throw new Error("Ozon не смог сформировать отчёт");
      }
      if (status !== "success") continue;
      if (typeof file !== "string" || !file) throw new Error("Ozon не вернул ссылку на отчёт");

      const url = new URL(file);
      if (url.protocol !== "https:" || url.port || url.username || url.password ||
          !/^(?:[a-z0-9-]+\.)*(?:ozon|ozone)\.ru$/.test(url.hostname)) {
        throw new Error("Ozon вернул ссылку с неподдерживаемым адресом");
      }
      const report = await fetch(url, { cache: "no-store", redirect: "error", signal });
      if (!report.ok) throw new Error("Скачивание отчёта Ozon вернуло HTTP " + report.status);
      state.pending = undefined;
      const result: PilotReport = {
        rows: inspectPilotReport(await report.arrayBuffer()),
        requestedAt: new Date(requestedAt).toISOString(),
        durationMs: Date.now() - requestedAt,
      };
      state.last = result;
      state.retryAt = Date.now() + reportCooldown;
      return Response.json({ ...result, retryAt: new Date(state.retryAt).toISOString() }, { headers: { "Cache-Control": "private, no-store" } });
    }
    return Response.json({ error: "Ozon ещё формирует отчёт. Следующий замер продолжит ожидание." }, { status: 503 });
  } catch (error) {
    if (state && error instanceof OzonRateLimited) {
      state.retryAt = Date.parse(error.retryAt);
      return backoff(state);
    }
    return Response.json({
      error: error instanceof Error && error.constructor === Error
        ? error.message
        : "Не удалось получить или прочитать отчёт Ozon",
    }, { status: 502 });
  }
}

export async function POST(request: Request) {
  if (request.headers.get("content-type") !== "application/json") {
    return Response.json({ error: "Некорректный тип запроса" }, { status: 415 });
  }
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  const { data, error } = await session.rpc("app_get_my_profile");
  const profile = Array.isArray(data) ? data[0] : data;
  if (error || !profile || marketLevel(await workScope(),"ozon","repricer")!==1) {
    return Response.json({ error: "Запуск доступен администратору" }, { status: 403 });
  }

  return exclusiveOperation("ozon-repricer-report", runReport, busyResponse);
}
