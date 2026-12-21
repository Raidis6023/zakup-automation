"use client";

import { useEffect, useRef } from "react";
import { routeTool } from "@/lib/usage/routes";
import { flush, setEnabled, setSource, track, observeAppearance } from "@/lib/usage/client";
import { useThemePreferences } from "./ui/theme-preferences";
import type { Entry } from "@/lib/usage/catalog";

function entry(anchor:HTMLAnchorElement):Entry {
  if (!anchor.closest("#workspace-sidebar")) return location.pathname==="/"?"home":"link";
  if (anchor.pathname==="/admin/scheduler") return anchor.closest(".home-ved-subnav-link")?"submenu":"scheduler";
  return "menu";
}

export default function UsageObserver({pathname}:{pathname:string}) {
  const {palette}=useThemePreferences();
  useEffect(()=>observeAppearance("palette."+palette),[palette]);
  const target=useRef<{path:string;entry:Entry}|null>(null);
  const last=useRef("");
  useEffect(()=>{
    let live=true;
    const check=()=>{void fetch("/api/usage",{cache:"no-store",referrerPolicy:"no-referrer"})
      .then(async r=>{const data=r.ok?await r.json():null;if(live)setEnabled(data?.enabled===true);})
      .catch(()=>{if(live)setEnabled(false);});};
    check();
    const poll=setInterval(check,300000);
    window.addEventListener("pagehide",flush);
    function click(e:MouseEvent) {
      const a=e.target instanceof Element?e.target.closest("a"):null;
      if (!(a instanceof HTMLAnchorElement)||a.origin!==location.origin||e.metaKey||e.ctrlKey||e.shiftKey||e.button!==0)return;
      const from=entry(a);
      if (a.pathname===location.pathname) {
        if (a.pathname==="/admin/scheduler") {
          setSource(from);
          track("admin.scheduler","command","visit",{entry:from});
        }
      } else target.current={path:a.pathname,entry:from};
    }
    document.addEventListener("click",click,true);
    return ()=>{live=false;flush();setEnabled(undefined);clearInterval(poll);
      document.removeEventListener("click",click,true);window.removeEventListener("pagehide",flush);};
  },[]);
  useEffect(()=>{
    const route=routeTool(pathname);
    const source=target.current?.path===pathname?target.current.entry:"direct";
    target.current=null;
    setSource(source);
    if(last.current!==pathname) last.current="";
    const shown=new Set<string>();
    const sidebar=document.getElementById("workspace-sidebar");
    const links=new IntersectionObserver(items=>{
      for(const item of items) {
        const a=item.target;
        if (document.hidden||!item.isIntersecting||item.intersectionRatio<.5||!(a instanceof HTMLAnchorElement)
          ||a.closest("[hidden],[aria-hidden=true]")||getComputedStyle(a).visibility==="hidden")continue;
        const t=routeTool(a.pathname);
        if (!t||t.id.startsWith("chat.")||t.id==="mp.cover_test")continue;
        const from=entry(a),key=[t.id,t.market,from].join(":");
        if (shown.has(key))continue;
        shown.add(key);
        track(t.id,"command","exposure",{market:t.market,entry:from});
      }
    },{threshold:.5});
    function scan(){
      links.disconnect();
      if(document.hidden)return;
      if (last.current!==pathname && route && route.id!=="mp.cover_test") {
        last.current=pathname;
        track(route.id,route.admin&&route.id==="task.manage"?"admin_page":"page","visit",{market:route.market,entry:source});
      }
      sidebar?.querySelectorAll("a[href]").forEach(a=>links.observe(a));
    }
    const changes=new MutationObserver(scan);
    if(sidebar)changes.observe(sidebar,{subtree:true,childList:true,attributes:true,attributeFilter:["hidden","aria-hidden","aria-expanded"]});
    const controls=new IntersectionObserver(items=>{
      for(const {target:el,isIntersecting,intersectionRatio} of items){
        if(!isIntersecting||intersectionRatio<.5||document.hidden||!(el instanceof HTMLElement)||
          el.matches(":disabled")||el.closest("[hidden],[aria-hidden=true]")||getComputedStyle(el).visibility==="hidden")continue;
        const id=el.dataset.usage;
        if(!id||shown.has(id))continue;
        shown.add(id);
        track(id,"command","exposure",{market:route?.market??"",entry:source});
      }
    },{threshold:.5});
    function observeControls(){
      controls.disconnect();
      if(document.hidden)return;
      const unique=new Set<string>();
      document.querySelectorAll<HTMLElement>("[data-usage]").forEach(el=>{
        const id=el.dataset.usage;
        if(!id||shown.has(id)||unique.has(id)||el.matches(":disabled")||!el.getClientRects().length)return;
        unique.add(id);controls.observe(el);
      });
    }
    let refresh=0;
    const added=new MutationObserver(records=>{
      if(records.some(record=>record.type==="attributes"||(Array.from(record.addedNodes).some(el=>
        el instanceof Element&&(el.hasAttribute("data-usage")||el.querySelector("[data-usage]")))))) {
        cancelAnimationFrame(refresh);refresh=requestAnimationFrame(observeControls);
      }
    });
    if(route&&["sku.list","proc.demand","proc.draft","proc.handoff","ved.accept","ved.order","mp.heatmap","admin.scheduler"].includes(route.id)){
      added.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:["disabled"]});
      observeControls();
    }
    document.addEventListener("visibilitychange",observeControls);
    const frame=requestAnimationFrame(scan);
    document.addEventListener("visibilitychange",scan);
    return ()=>{cancelAnimationFrame(frame);links.disconnect();changes.disconnect();document.removeEventListener("visibilitychange",scan);
      cancelAnimationFrame(refresh);controls.disconnect();added.disconnect();document.removeEventListener("visibilitychange",observeControls);};
  },[pathname]);
  return null;
}
