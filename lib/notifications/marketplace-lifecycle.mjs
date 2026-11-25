// Marketplace cards are generated from the current scheduler snapshot, not
// a growing notification archive. Only prune identifiers owned by that feed.
const marketStatus = /^marketplace-status:(ozon|wildberries|yandex_market):\d{4}-\d{2}-\d{2}:[0-9a-f]+$/i;
const oldSuccess = /^(ozon|wildberries|yandex_market):\d{4}-\d{2}-\d{2}T/;
export function isMarketplaceStatusId(id) { return marketStatus.test(id); }
export function isLegacyMarketplaceFailure(row) {
  return row.kind === "sync_failure" && row.category === "sync" &&
    /^Ошибка загрузки (ozon|wildberries|yandex_market)$/i.test(row.title);
}
export function pruneMarketplaceDismissals(dismissed, currentIds) {
  const current = new Set(currentIds.filter(isMarketplaceStatusId));
  // Only a complete authoritative snapshot can retire the old identifiers.
  if (current.size !== 3 || new Set([...current].map(id=>id.split(":")[1])).size !== 3 ||
      new Set([...current].map(id=>id.split(":")[2])).size !== 1) return [...dismissed];
  return [...dismissed].filter(id => !oldSuccess.test(id) &&
    (!isMarketplaceStatusId(id) || current.has(id)));
}
