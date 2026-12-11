/** Human-readable provider errors. Raw messages remain available as diagnostics. */
export function supplyIssueText(message:string|null|undefined,fallback="Маркетплейс не подтвердил операцию"){
  const raw=(message??"").trim();
  if(!raw)return fallback;
  if(/NOT_AVAILABLE_CLUSTERS/i.test(raw))return "Кластер недоступен для поставки";
  if(/NO_AVAILABLE_TIME|NO_SLOT|NO_TIMESLOT/i.test(raw))return "Нет доступного таймслота";
  if(/(?:^|\D)429(?:\D|$)|TOO_MANY_REQUESTS|RATE_LIMIT/i.test(raw))return "Маркетплейс ограничил частоту запросов";
  if(/CAN_NOT_CREATE_DRAFT/i.test(raw))return "Не удалось создать черновик заявки";
  if(/^[{\[]|\b(?:HTTP|PGRST|TypeError|FetchError)\b/i.test(raw))return fallback;
  if(!/[А-Яа-яЁё]/.test(raw))return fallback;
  return raw.replace(/(?:[\s:;·-]+[A-Z][A-Z0-9_]{5,})+\s*$/,"").trim()||fallback;
}
