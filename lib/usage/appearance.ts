import { themePalettes } from "../../app/ui/theme-palettes";
import { chatWallpapers } from "../../app/messenger/wallpaper-catalog";
import type { UsageEvent } from "./report";

export const appearanceNames:Record<string,string>=Object.fromEntries([
  ...themePalettes.map(p=>["palette."+p.id,p.name]),
  ...chatWallpapers.map(p=>["wallpaper."+p.id,p.name]),
]);

// One vote per employee and category, even across multiple page visits.
export function appearanceCounts(events:UsageEvent[],filtered:boolean) {
  function category(prefix:string){
    const last=new Map<string,UsageEvent>();
    for(const e of events){
      if(e.feature!=="settings.appearance"||e.stage!=="result"||
         !e.action.startsWith(prefix)||!Object.hasOwn(appearanceNames,e.action))continue;
      const prev=last.get(e.actor);
      if(!prev||(prev.ts??0)<=(e.ts??0))last.set(e.actor,e);
    }
    const counts=new Map<string,number>();
    for(const e of last.values())counts.set(e.action,(counts.get(e.action)??0)+1);
    return [...counts].filter(([,n])=>!filtered||n>=3).sort((a,b)=>b[1]-a[1]);
  }
  return {palettes:category("palette."),wallpapers:category("wallpaper.")};
}
