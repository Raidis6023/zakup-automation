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


export function campaignRetryDelay(attempt,base){
 return attempt>=5?Math.max(base,86400000):attempt===4?Math.max(base,21600000):
  attempt===3?Math.max(base,10800000):base;
}
export function scheduledRetryBatch(ready,attempts,charges){
 const sorted=[...ready].sort((a,b)=>Number(!!charges?.[b]?.events)-Number(!!charges?.[a]?.events)||
  (attempts[a]??0)-(attempts[b]??0));
 const useV4=id=>(attempts[id]??0)>=3&&(attempts[id]??0)%2===1;
 const v4=sorted.length>0&&useV4(sorted[0]);
 const compatible=sorted.filter(id=>useV4(id)===v4);
 const boundary=compatible.slice(0,10).findIndex(id=>(attempts[id]??0)>=2);
 const size=v4?50:(attempts[compatible[0]]??0)>=4?25:
  (attempts[compatible[0]]??0)>=2?1:boundary>0?boundary:10;
 return {batch:compatible.slice(0,size),v4};
}

export function primaryAdvertisingBatch(ready,attempts,charges,versions,background=false){
 const sorted=[...ready].sort((a,b)=>Number(!!charges?.[b]?.events)-Number(!!charges?.[a]?.events)||
  (attempts[a]??0)-(attempts[b]??0));
 const v4=id=>versions[id]!=="v4";
 const first=sorted[0],primary=v4(first);
 const count=attempts[first]??0;
 return {batch:sorted.filter(id=>v4(id)===primary).slice(0,primary?50:background?25:count>=3?1:count>=2?10:50),v4:primary};
}


// v8 uses the alternate documented endpoint promptly after a partial or
// empty response. Only per-campaign artificial delays are shortened;
// the shared persisted account rate guard remains authoritative.
export function v8CampaignRetryDelay(attempt,version){
 if(attempt===1&&version==="v4")return 60000;
 return (attempt<=2?5:attempt===3?15:attempt===4?30:60)*60000;
}
