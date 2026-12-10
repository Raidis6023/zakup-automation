export const coverageMarketplaces = [
  { key: "ozon", label: "Ozon" },
  { key: "wildberries", label: "Wildberries" },
  { key: "yandex_market", label: "Яндекс Маркет" },
] as const;

export type Coverage = {
  from: string | null;
  through: string;
  days: {
    marketplace: typeof coverageMarketplaces[number]["key"];
    day: string;
    automatic: boolean;
    excel: boolean;
  }[];
};

type DateRange = { from: string; to: string };

export function summarizeCoverage(coverage: Coverage) {
  return coverageMarketplaces.map(marketplace => {
    const dates = new Map(coverage.days
      .filter(row => row.marketplace === marketplace.key)
      .map(row => [row.day, row]));
    const present: DateRange[] = [];
    const missing: DateRange[] = [];
    let presentCount = 0;
    let missingCount = 0;
    const excelOnly: string[] = [];
    let previous: DateRange[] | null = null;
    if (coverage.from) {
      const first = Date.parse(coverage.from + "T00:00:00Z");
      const last = Date.parse(coverage.through + "T00:00:00Z");
      for (let time = first; time <= last; time += 86_400_000) {
        const day = new Date(time).toISOString().slice(0, 10);
        const row = dates.get(day);
        const ranges = row ? present : missing;
        if (row) {
          presentCount++;
          if (row.excel && !row.automatic) excelOnly.push(day);
        } else {
          missingCount++;
        }
        if (ranges === previous) ranges[ranges.length - 1].to = day;
        else ranges.push({ from: day, to: day });
        previous = ranges;
      }
    }
    return { ...marketplace, present, missing, presentCount, missingCount, excelOnly };
  });
}
