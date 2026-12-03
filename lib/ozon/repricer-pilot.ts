import { read as readWorkbook, utils } from "xlsx";

export const pilotOffers = [
  { sku: "3125666986", offerId: "колун 3600 гр AVA-1952", target: 1717, maxSellerPrice: 4000 },
  { sku: "3125835126", offerId: "колун 4500 гр AVA-1953", target: 1826, maxSellerPrice: 4000 },
] as const;

function normalize(value: unknown) {
  return String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function money(value: unknown) {
  const raw = String(value ?? "").replace(/[\s₽]/g, "").replace(",", ".");
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) return null;
  const amount = Number(raw);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

export function inspectPilotReport(file: ArrayBuffer) {
  const book = readWorkbook(file, { type: "array", raw: true, codepage: 65001 });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet) throw new Error("Отчёт Ozon пуст");
  const [headers = [], ...rows] = utils.sheet_to_json<unknown[]>(sheet, {
    header: 1, raw: true, blankrows: false,
  });
  const columns = headers.map(normalize);
  const sku = columns.indexOf("sku");
  const article = columns.indexOf("артикул");
  const card = columns.indexOf("с картой");
  const site = columns.indexOf("цена на сайте");
  const limit = columns.indexOf("предельная цена");
  const seller = limit >= 0 ? limit : columns.indexOf("ваша цена");

  if (sku < 0 || article < 0 || (card < 0 && site < 0)) {
    throw new Error("В отчёте нужны SKU, артикул и столбец «С картой» или «Цена на сайте»");
  }

  return pilotOffers.map((offer) => {
    const matches = rows.filter((row) =>
      String(row[sku] ?? "").trim() === offer.sku &&
      normalize(row[article]) === normalize(offer.offerId),
    );
    if (matches.length !== 1) throw new Error("Нет однозначной строки отчёта для SKU " + offer.sku);
    const row = matches[0];
    const buyerPrice = money(row[card >= 0 ? card : site]);
    const sellerPrice = money(row[seller]);
    if (buyerPrice === null) throw new Error("Нет цены покупателя для SKU " + offer.sku);

    const belowTarget = Math.round(buyerPrice * 100) < offer.target * 99;
    const proposal = belowTarget && sellerPrice !== null && sellerPrice < offer.maxSellerPrice
      ? Math.min(offer.maxSellerPrice, Math.ceil(sellerPrice * offer.target / buyerPrice))
      : null;

    return {
      sku: offer.sku, offerId: offer.offerId, target: offer.target, buyerPrice, sellerPrice, belowTarget, proposal,
      buyerColumn: card >= 0 ? "С картой" : "Цена на сайте",
      sellerColumn: limit >= 0 ? "Предельная цена" : "Ваша цена",
    };
  });
}

export type PilotReport = {
  rows: ReturnType<typeof inspectPilotReport>;
  requestedAt: string;
  durationMs: number;
};
