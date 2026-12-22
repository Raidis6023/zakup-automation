"use client";
import {createContext,useContext} from "react";
import {emptyScope} from "@/lib/workspace/policy";

const Work = createContext(emptyScope);
export const WorkProvider = Work.Provider;
export const useWork = () => useContext(Work);
export function useUnitMarket(){
  const {market}=useWork();
  return market==="wildberries"?"wb":market==="yandex_market"?"ym":market;
}
