// Read-only heartbeat. A blocked queue is reported separately by the operator check.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { STAGES, reportDay } from "./status.mjs";

try {
  const path = process.env.PANDA_SCHEDULER_STATUS_FILE ||
    join(process.env.SCHEDULER_STATE_DIR || "/state", "marketplace-status.json");
  const report = JSON.parse(await readFile(path, "utf8"));
  const now = new Date();
  const age = now.getTime() - Date.parse(report.checkedAt);
  if (!(age >= 0 && age < 420000) || report.day !== reportDay(now) ||
      !STAGES.every(([, route]) => ["pending","waiting","running","failed","complete"].includes(report.stages?.[route]?.state))) {
    throw new Error();
  }
  if (process.argv.includes("--operator")) {
    console.log("Цикл %s, связь %s UTC", report.day, report.checkedAt.slice(11,19));
    if(report.control?.paused)console.log("Очередь приостановлена пользователем; выполнявшийся запрос завершается штатно");
    if(report.control?.available===false){
      console.error("Канал управления недоступен; новые задания не запускаются");
      process.exitCode=2;
    }
    for (const [market, route, label] of STAGES) {
      console.log("%s | %s | %s", market, label, report.stages[route].state);
    }
    if(report.engineVersion===8){
      console.log("Планировщик v8: шесть независимых очередей");
      if(Array.isArray(report.quarantinedLanes)&&report.quarantinedLanes.length){
        console.error("Требуют сверки очереди: %s; независимые продолжаются",report.quarantinedLanes.join(", "));
        process.exitCode=2;
      }
    }else if(Array.isArray(report.quarantined)&&report.quarantined.includes("ozon")){
      console.error("Ozon ожидает сверки; независимые задачи продолжаются");
      process.exitCode=2;
    }
    if (report.blocked) {
      console.error("Очередь остановлена до сверки последнего запроса");
      process.exitCode = 2;
    }
  }
} catch {
  console.error("Нет свежего читаемого журнала планировщика");
  process.exitCode = 1;
}
