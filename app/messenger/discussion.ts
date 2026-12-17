export function orderNumber(value: string) {
  return /(?:^|[\s[(])заказ\s*(?:№|#|N)?\s*(\d{1,18}(?:[-/]\d+)*)(?!\d)/iu.exec(value)?.[1];
}

// History arrives in ascending ID order after mergeMessages.
export function threadRoots(all: { id: number; quote?: { id: number } | null }[]) {
  const roots = new Map<number, number>();
  for (const row of all) {
    const parent = row.quote?.id;
    roots.set(row.id, parent ? roots.get(parent) ?? parent : row.id);
  }
  return roots;
}
