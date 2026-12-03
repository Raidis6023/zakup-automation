import { histogram, localDay, markets, maxDays, shiftDay, type Market } from "@/lib/order-heatmap";
import { readHourlyOrders } from "@/lib/server/order-heatmap";

export const runtime = "nodejs";
export const maxDuration = 60;

function validDay(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value))
    && shiftDay(value, 0) === value;
}

export async function GET(request: Request) {
  // The workspace proxy verifies the session, account and password status.
  const params = new URL(request.url).searchParams;
  const market = params.get("market") as Market;
  const article = params.get("article")?.trim() ?? "";
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const zone = params.get("zone");
  const offset = zone === "msk" ? 3 : 7;
  if (!markets.includes(market) || article.length > 160
    || !validDay(from) || !validDay(to) || from > to
    || to > localDay(Date.now(), offset) || to > shiftDay(from, maxDays - 1)
    || (zone !== "msk" && zone !== "krsk")) {
    return Response.json({ error: "Проверьте артикул и период (до 30 дней)." }, { status: 400 });
  }

  const suffix = offset === 3 ? "T00:00:00+03:00" : "T00:00:00+07:00";
  const start = Date.parse(from + suffix);
  const end = Date.parse(shiftDay(to, 1) + suffix);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(53_000)]);
  try {
    const result = await readHourlyOrders({ market, article, from, to, start, end, signal });
    function series(data: typeof result.overall) {
      return {
        hours: histogram(data.orders, start, end, offset),
        cancelled: histogram(data.cancellations, start, end, offset),
        cancellationTimes: [...data.cancellations.values()]
          .filter(time => time >= start && time < end).sort((a, b) => a - b),
        undated: data.undated.size,
      };
    }
    const overall = series(result.overall);
    const selected = article ? series(result.selected) : null;
    return Response.json({ hours: (selected ?? overall).hours, overall, selected }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    const message = signal.aborted
      ? "Источник не успел ответить. Выберите более короткий период или повторите позже."
      : error instanceof Error ? error.message : "Не удалось получить данные заказов.";
    return Response.json({ error: message }, { status: 502 });
  }
}
