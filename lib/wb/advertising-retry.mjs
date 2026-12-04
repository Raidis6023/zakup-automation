// This integration sends no X-Client-Secret. Plain Base tokens have a
// one-hour fullstats interval. This claim is used only to slow down requests.
export function advertisingRequestInterval(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    if (payload?.acc === 1) return 3600000;
  } catch { /* Unrecognized token formats retain the existing interval. */ }
  return 21000;
}

// Older checkpoints record a single retry date after a blank/partial batch.
// Only its recorded campaign IDs share that date. A 429 still applies to all.
export function restoreAdvertisingRetry(state, deferred, now) {
  /** @type {Record<number, number>} */
  const byCampaign = {};
  const saved = state?.retry_after_by_campaign;
  if (saved) {
    for (const id of deferred) {
      if (Number.isFinite(saved[id]) && saved[id] > now) byCampaign[id] = saved[id];
    }
  }
  const until = Date.parse(state?.retryAt);
  if (!(until > now)) return { byCampaign };
  if (state.window_retry_at === state.retryAt || state.limit_status === 429 || state.missing_reason === 'BILLED_CAMPAIGN_UNMAPPED') {
    return { byCampaign, windowRetryAt: state.retryAt };
  }
  if (saved) return { byCampaign };
  const affected = new Set(Array.isArray(state.empty_campaign_ids) ? state.empty_campaign_ids : []);
  if ((state.empty_status === 200 || state.empty_status === 204) && affected.size) {
    for (const id of deferred) if (affected.has(id)) byCampaign[id] = until;
    return { byCampaign };
  }
  // Older states with an unspecified cause retain their original restriction.
  return { byCampaign, windowRetryAt: state.retryAt };
}

export function readyAdvertisingCampaigns(deferred, byCampaign, now) {
  return deferred.filter(id => !(byCampaign[id] > now));
}

export function nextAdvertisingRetry(deferred, byCampaign, now) {
  let earliest = Infinity;
  for (const id of deferred) {
    if (!(byCampaign[id] > now)) return undefined;
    earliest = Math.min(earliest, byCampaign[id]);
  }
  return Number.isFinite(earliest) ? new Date(earliest).toISOString() : undefined;
}
