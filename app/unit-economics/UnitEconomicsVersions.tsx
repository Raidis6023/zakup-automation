"use client";
import {useState} from "react";
import Link from "next/link";
import UnitEconomicsClient from "./UnitEconomicsClient";
import UnitEconomicsPilotClient from "./UnitEconomicsPilotClient";
export default function UnitEconomicsVersions(){
 const [version,setVersion]=useState<"classic"|"pilot">("classic");
 return <div className="unit-version-root" data-unit-version={version}>
  <div className="unit-version-row">
   {version==="classic"&&<div className="unit-actions-main">
    <Link href="/unit-economics/commissions" className="unit-button">Комиссии</Link>
    <Link href="/unit-economics/logistics" className="unit-button">Логистика и тарифы</Link>
   </div>}
  <div className="unit-version-controls" role="group" aria-label="Версия юнит-экономики">
   <span>Версия:</span>
   <button type="button" className={version==="classic"?"active":""} aria-pressed={version==="classic"} onClick={()=>setVersion("classic")}>Текущая</button>
   <button type="button" className={version==="pilot"?"active":""} aria-pressed={version==="pilot"} onClick={()=>setVersion("pilot")}>Новая · пилот</button>
  </div>
  </div>
  {version==="classic"?<UnitEconomicsClient/>:<UnitEconomicsPilotClient/>}
 </div>;
}
