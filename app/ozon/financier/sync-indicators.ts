export type OzonCoverage = {
  from: string; to: string; synced_days: number; total_days: number;
  missing_days: string[]; ads_covered: boolean; ads_covered_days: number;
  background_jobs: Array<{day:string;status:string;last_error:string|null}>;
};
export type AdvertisingCoverage = {from:string;to:string;complete_days:number;expected_days:number;worker_phase?:string|null};
type State = {tone:"good"|"warning"|"bad"|"neutral";text:string;detail:string};
export function ozonCoverageKey(from:string,to:string){return from+"|"+to;}
export function ozonSyncIndicators(from:string,to:string,report:OzonCoverage|undefined,ads:AdvertisingCoverage|null,checking:boolean,adsBusy:boolean,failure:string|undefined,adsFailure:string|undefined){
  const current=report?.from===from&&report.to===to?report:undefined;
  const progress=ads?.from===from&&ads.to===to?ads:null;
  const state=(tone:State["tone"],text:string,detail:string):State=>({tone,text,detail});
  const financeCount=current?current.synced_days+" / "+current.total_days+" дн.":"";
  const failed=current?.background_jobs?.find(j=>current.missing_days.includes(j.day)&&(/error|fail/i.test(j.status)||j.last_error));
  const finance=checking?state("neutral","Проверка / загрузка",financeCount):
    failure?state("bad","Ошибка проверки",failure):
    current&&current.total_days>0&&current.missing_days.length===0&&current.synced_days===current.total_days?state("good","Синхронизация завершена",financeCount):
    failed?state("bad","Есть ошибки загрузки",financeCount+" · "+(failed.last_error??failed.status)):
    current?state("warning","Данные неполные",financeCount):state("neutral","Период не проверен","Сформируйте отчёт за выбранные даты");
  const adDays=current?.ads_covered_days??progress?.complete_days;
  const adTotal=progress?.expected_days??current?.total_days;
  const adCount=adDays!==undefined&&adTotal!==undefined?adDays+" / "+adTotal+" дн.":"";
  const adComplete=current?current.ads_covered&&current.total_days>0:progress?progress.expected_days>0&&progress.complete_days===progress.expected_days:false;
  const advertising=adsBusy?state("neutral","Загрузка рекламы",adCount):
    adComplete?state("good","Финансовая сверка завершена",adCount):
    current&&progress&&progress.expected_days>0&&progress.complete_days===progress.expected_days?
      state("warning","Отчёты получены","Финансовая сверка · "+adCount):
    adsFailure?state("bad","Ошибка проверки / загрузки",adsFailure):
    progress?.worker_phase==="ozon_global_quota"?state("warning","Ограничение Ozon",adCount):
    adTotal!==undefined&&adTotal>0?state("warning","Данные неполные","Финансовая сверка · "+adCount):
    state("neutral","Период не проверен","Сформируйте отчёт за выбранные даты");
  return {finance,advertising};
}
