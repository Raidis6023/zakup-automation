import {requireVedAccess} from "@/lib/ved-calculation/server-access";
import PriceTrial from "./PriceTrial";
import {readTrial} from "./trials";
import VedSectionIntro from "../../VedSectionIntro";
import VedCalculator from "./VedCalculator";
import VedWholeOfferCalculator from "./VedWholeOfferCalculator";
import "./calculator.css";
import "./ved-whole-offer.css";

export default async function VedCalculatorPage({searchParams}:{
 searchParams:Promise<{offerId?:string;offerItem?:string;snapshotId?:string;versionId?:string}>;
}){
 const search=await searchParams;
 const offerId=typeof search.offerId==="string"?search.offerId:"";
 const access=await requireVedAccess();
 if(!access.canEdit){
  const source={snapshot:search.snapshotId,item:search.offerItem,version:search.versionId};
  const data=await readTrial(source);
  return <VedSectionIntro title="Калькулятор ВЭД" description="Личная песочница · изменения видны только вам">
   {data?<PriceTrial key={data.base.id+data.key} data={data} source={source}/>:<p>Выберите товар с готовым расчётом в реестре.</p>}
  </VedSectionIntro>
 }
 return <VedSectionIntro
  title={offerId?"Общий расчёт коммерческого предложения":"Калькулятор ВЭД"}
  description={offerId?"Все товары КП, сохранение общей версии, Excel с фото и формулами":
   "Расчёт себестоимости: 40HQ, MOQ и справочный 1 м³"}>
  <article className="ved-module-panel ved-calculator-panel">
   {offerId?<VedWholeOfferCalculator offerId={offerId}
    initialItemId={typeof search.offerItem==="string"?search.offerItem:undefined}
    initialVersionId={typeof search.versionId==="string"?search.versionId:undefined}
   />:<VedCalculator/>}
  </article>
 </VedSectionIntro>;
}
