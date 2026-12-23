// Prices in roubles. Compare integer kopecks with 99% of the target.
export function priceDecision(offer: { target: number; maxSellerPrice: number }, buyerPrice: number, sellerPrice: number | null) {
  const belowTarget = Math.round(buyerPrice * 100) < offer.target * 99;
  const proposal = belowTarget && sellerPrice !== null && sellerPrice < offer.maxSellerPrice
    ? Math.min(offer.maxSellerPrice, Math.ceil(sellerPrice * offer.target / buyerPrice))
    : null;
  return { belowTarget, proposal };
}
