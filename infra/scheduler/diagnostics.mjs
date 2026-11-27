// Only normalized classifications leave the server; provider payloads never do.
export function diagnosticFacts(body){
  const messages=[],codes=[];
  const walk=(x,depth=0)=>{
    if(!x||typeof x!=="object"||depth>5)return;
    for(const k of ["error","detail","message","last_error","phase","code","reason","replenishment_error"]){
      if(typeof x[k]==="string")messages.push(x[k].slice(0,1200));
    }
    for(const k of ["provider_http_status","http_status","httpStatus","status"]){
      if(Number.isInteger(x[k])&&(x[k]===204||x[k]>=400&&x[k]<=599))codes.push(x[k]);
    }
    for(const k of ["finance","auxiliary","advertising","storage","orders","mapping","transit","crossdock","results","daily_sku","dataSync","result","replenishment","body","steps","products","stocks","sales","sales_daily"])walk(x[k],depth+1);
  };
  walk(body);
  const s=messages.join(" ");
  for(const m of s.matchAll(/\b(?:HTTP|status)\s*[:=]?\s*(204|[45]\d\d)\b/gi))codes.push(Number(m[1]));
  const knownPaths=["/v1/analytics/stocks","/v1/finance/accrual/by-day","/v3/supply-order/get","/v1/supply-order/bundle","/api/client/token","/adv/v3/fullstats","/v3/product/info/list"];
  const path=knownPaths.find(p=>s.includes(p))??null;
  const cat=/daily accruals token is expired/i.test(s)?"CURSOR_EXPIRED":
    codes.includes(401)||codes.includes(403)||/auth_failed/i.test(s)?"AUTH":
    codes.includes(429)||/ozon_global_quota|rate.limit|too many requests/i.test(s)?"RATE_LIMIT":
    codes.includes(204)||/WB_EMPTY_204/i.test(s)?"EMPTY_RESPONSE":
    /SYNC_BUSY/i.test(s)?"BUSY":
    /UNABLE_TO_GET_ISSUER_CERT_LOCALLY|certificate/i.test(s)?"TLS":
    /fetch failed|ECONNRESET|ENOTFOUND|timeout|сетев/i.test(s)?"NETWORK":
    /supabase|postgres|database|баз[аы] данных/i.test(s)?"DATABASE":"UNCONFIRMED";
  const providerStatus=cat==="CURSOR_EXPIRED"?400:cat==="AUTH"?(codes.includes(403)?403:401):cat==="RATE_LIMIT"?429:cat==="EMPTY_RESPONSE"?204:codes[0]??null;
  return {category:cat,providerStatus,providerPath:path};
}
export function diagnosticLabel(f){
  const labels={CURSOR_EXPIRED:"Истёк курсор начислений",AUTH:"Ошибка авторизации или прав доступа",RATE_LIMIT:"Ожидание лимита запросов",EMPTY_RESPONSE:"Пустой ответ: данные не подтверждены",BUSY:"Обновление уже выполняется",TLS:"Ошибка сертификата",NETWORK:"Ошибка соединения",DATABASE:"Ошибка базы данных",UNCONFIRMED:"Результат не подтверждён"};
  return (labels[f.category]??labels.UNCONFIRMED)+(f.providerStatus?" (HTTP "+f.providerStatus+")":"");
}
