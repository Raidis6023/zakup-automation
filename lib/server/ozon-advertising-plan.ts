import "server-only";
import {recoveryStart,earlierRecoveryEnd,financeDays} from "@/lib/server/november-finance-recovery";
import {createAdminClient} from "@/lib/supabase/admin";

// Idempotent ad planning; scheduled Seller finances never call this helper.
export async function seedOzonAdvertising(krasnoyarskToday:string,db=createAdminClient()){
    // Advertising is independent of the Seller accrual ledger.
    // NEVER postpone fresh days because an old 28-day campaign report is
    // unfinished: that was the cause of the October 28–November gaps.
    const yesterday=new Date(Date.parse(krasnoyarskToday+'T00:00:00Z')-86400000);
    const currentTo=yesterday.toISOString().slice(0,10);
    // Recover missing advertising coverage throughout the rolling finance window.
    const recentFrom=new Date(yesterday.getTime()-27*86400000).toISOString().slice(0,10);
    const olderDays = financeDays(recoveryStart, earlierRecoveryEnd(recentFrom));
    const days = [...olderDays, ...financeDays(recentFrom, currentTo)];
    const {data:alreadyCovered,error:coverageError}=await db.from('ozon_finance_ad_coverage')
      .select('day').eq('account_key','main').in('day',days);
    if(coverageError)throw coverageError;
    const covered=new Set((alreadyCovered??[]).map(x=>x.day));
    const {data:existing,error:jobsError}=await db.from('ozon_finance_ad_sync_jobs')
      .select('date_from,date_to,status').eq('account_key','main')
      .in('date_from',days);
    if(jobsError)throw jobsError;
    const existingSingles=new Set((existing??[]).filter(x=>x.date_from===x.date_to).map(x=>x.date_from));
    const newDays:string[]=[];
    for (const day of days) {
      if(covered.has(day)||existingSingles.has(day))continue;
      const insert=await db.from('ozon_finance_ad_sync_jobs').upsert({
       account_key:'main',date_from:day,date_to:day,status:'pending',last_error:null
      },{onConflict:'account_key,date_from,date_to',ignoreDuplicates:true});
      if(insert.error)throw insert.error;
      newDays.push(day);
    }
    return newDays;
}
