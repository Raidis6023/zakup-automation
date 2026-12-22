import { level } from "@/lib/workspace/policy";
import {workScope} from "@/lib/workspace/server";
import VedSectionIntro from "../VedSectionIntro";
import VedOfferUploadDialog from "./VedOfferUploadDialog";
import VedCommercialOffersList from "./VedCommercialOffersList";
import "./ved-offer-upload.css";

export default async function VedCommercialOffersPage(){
 const canEdit=level(await workScope(),"offers")===2;
 return <VedSectionIntro className="ved-commercial-offers-page" title="Коммерческие предложения"
   description="Исходные КП, распознанные товары, история расчётов"
   actions={canEdit && <VedOfferUploadDialog/>}>
   <VedCommercialOffersList/>
 </VedSectionIntro>;
}
