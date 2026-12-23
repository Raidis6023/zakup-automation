'use client';
import { displayNumber } from "@/lib/number-display";
import {useEffect,useId,useRef,useState} from 'react';
import './bi-charts.css';
import {observeWorkspaceGeometry} from '../../ui/sidebar-motion';
import {chartGrid} from './chart-grid';
export type ChartPoint={day:string;values:Record<string,number|null>};
export type ChartSeries={key:string;label:string;color:string;negativeColor?:string;unit?:string};
function metricFor(unit:string,key:string) {
 if (unit === "%") return /^(ctr|cr|cartCR|orderCR|conversion)$/i.test(key) ? "conversion"
  : key === "profitability" ? "profitability" : "percent";
 if (unit === "₽") return /^(cpc|cpm|cpo)$/i.test(key) ? "clickCost" : "amount";
 return unit === "шт." ? "count" : "coefficient";
}
export const chartNumber=(n:number|null,unit:string,card=false,key="")=>n===null?"Нет данных":
 displayNumber(n,metricFor(unit,key),unit,{card});
export function chartDomain(values:number[],zero=false){if(!values.length)return [0,1];const min=Math.min(...values),max=Math.max(...values),pad=(max-min||Math.max(Math.abs(max)*.1,1))*.16;return [zero?Math.min(0,min-pad):min>=0?Math.max(0,min-pad):min-pad,Math.max(max+pad,zero?1:-Infinity)];}
export default function BiChart({points,series,unit='₽',stacked=false,zero=false,label,compact=false,lineOnly=false,insidePercent=false,fit=false}:{points:ChartPoint[];series:ChartSeries[];unit?:string;stacked?:boolean;zero?:boolean;label:string;compact?:boolean;lineOnly?:boolean;insidePercent?:boolean;fit?:boolean}){
 const ref=useRef<HTMLDivElement>(null),[width,setWidth]=useState(900),[active,setActive]=useState<number|null>(null),id=useId().replace(/:/g,'');
 const [height,setHeight]=useState(300);
 useEffect(()=>{
  const el=ref.current;if(!el)return;
  const measure=()=>{
   setWidth(el.clientWidth);
   if(fit&&el.clientHeight)setHeight(el.clientHeight);
  };
  measure();
  const geometry=observeWorkspaceGeometry(el,[el],measure);
  return()=>geometry.dispose();
 },[fit]);
 // Fitted charts keep every point, thinning only labels and markers.
 const count=Math.max(1,points.length),measured=Math.max(320,width);
 const h=fit?height:compact?270:!stacked&&count<=8?340:476;
 const axes=stacked?[unit]:Array.from(new Set(series.map(item=>item.unit??unit)));
 const axisUnit=axes[0]??unit, rightUnit=axes[1];
 const crossings=new Map<string,number>();
 const domainFor=(axis:string)=>{
  if(stacked)return [0,100];
  const values=points.flatMap(p=>series.filter(s=>(s.unit??unit)===axis).map(s=>p.values[s.key])
   .filter((v):v is number=>v!=null&&Number.isFinite(v)));
  const negative=values.some(v=>v<0);
  const domain=chartDomain(values,zero||negative);
  if(negative&&values.some(v=>v>0))crossings.set(axis,-domain[0]/(domain[1]-domain[0]));
  return domain;
 };
 const domains=new Map(axes.map(axis=>[axis,domainFor(axis)]));
 const ticks=[0,.25,.5,.75,1];
 const tickLabels=(axis:string)=>{
  const [lo,hi]=domains.get(axis)??[0,1];
  const values=ticks.map(t=>lo+(hi-lo)*t);
  const key=series.find(s=>(s.unit??unit)===axis)?.key??"";
  const labels=values.map(v=>chartNumber(v,axis,true,key));
  // Tight ranges need extra decimal places on the scale to keep ticks distinct.
  if(new Set(labels).size===labels.length)return labels;
  for(let d=1;d<=12;d++){
   const precise=values.map(v=>displayNumber(v,d,axis,{card:true}));
   if(new Set(precise).size===values.length)return precise;
  }
  return labels;
 };
 const leftTicks=tickLabels(axisUnit),rightTicks=rightUnit?tickLabels(rightUnit):null;
 const gutter=(labels:string[])=>Math.max(76,18+Math.max(...labels.map(s=>s.length))*7);
 const left=gutter(leftTicks),right=rightTicks?gutter(rightTicks):20,top=fit?14:22,bottom=fit?36:48;
 const grid=chartGrid(ticks,h-top-bottom,crossings.get(axisUnit),crossings.get(rightUnit));
 const w=Math.max(left+right+100,fit?width:Math.max(measured,140+count*(stacked&&insidePercent?44:24)));
 const plot=w-left-right;
 const labelInterval=Math.max(1,Math.ceil(count/Math.max(1,Math.floor(plot/55))));
 const showDate=(i:number)=>i===count-1||(
  i%labelInterval===0&&(!fit||i===0||count-1-i>=labelInterval)
 );
 const x=(i:number)=>left+(i+.5)/Math.max(1,points.length)*plot;
 const y=(v:number,axis=axisUnit)=>{
  const [lo,hi]=domains.get(axis)??[0,1];
  return h-bottom-(v-lo)/(hi-lo)*(h-top-bottom);
 };
 const selected=active===null?null:points[active],barWidth=plot/Math.max(1,points.length);
 const missing=points.some(p=>series.some(s=>p.values[s.key]===null||p.values[s.key]===undefined));
 return <div className="bi-chart-viewport" ref={ref}><div className="bi-chart-canvas" style={{width:w,height:fit?'100%':h,margin:"0 auto"}}>
 <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label} tabIndex={0}
  onKeyDown={e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();setActive(i=>Math.max(0,Math.min(points.length-1,(i??0)+(e.key==='ArrowRight'?1:-1))))}if(e.key==='Escape')setActive(null)}}
  onPointerMove={e=>{const r=e.currentTarget.getBoundingClientRect();setActive(Math.max(0,Math.min(points.length-1,Math.floor(((e.clientX-r.left)*(fit&&r.width?w/r.width:1)-left)/plot*points.length))))}}
  onPointerLeave={()=>setActive(null)}>
 <defs>{series.flatMap(s=>[
  <linearGradient id={id+s.key} key={s.key} x1="0" y1="0" x2="0" y2="1"><stop stopColor={s.color} stopOpacity=".22"/><stop offset="1" stopColor={s.color} stopOpacity="0"/></linearGradient>,
  <linearGradient id={id+s.key+'negative'} key={s.key+'negative'} x1="0" y1="0" x2="0" y2="1"><stop stopColor={s.negativeColor??'#ef4444'} stopOpacity=".08"/><stop offset="1" stopColor={s.negativeColor??'#ef4444'} stopOpacity=".42"/></linearGradient>,
  <clipPath id={id+s.key+'positive'} key={s.key+'positive'}><rect x={left} y={top} width={plot} height={Math.max(0,Math.min(h-bottom,y(0,s.unit))-top)}/></clipPath>,
  <clipPath id={id+s.key+'negative-clip'} key={s.key+'negative-clip'}><rect x={left} y={Math.max(top,Math.min(h-bottom,y(0,s.unit)))} width={plot} height={Math.max(0,h-bottom-Math.max(top,Math.min(h-bottom,y(0,s.unit))))}/></clipPath>
 ])}</defs>
 {grid.regular.map(({at:t,index:i})=>{
  const lineY=h-bottom-t*(h-top-bottom);
  return <g key={t}>
   <line x1={left} x2={w-right} y1={lineY} y2={lineY} stroke="currentColor" opacity=".09"/>
   <text x={left-10} y={lineY+4} textAnchor="end" className="bi-axis">{leftTicks[i]}</text>
   {rightTicks&&<text x={w-right+9} y={lineY+4} className="bi-axis">{rightTicks[i]}</text>}
  </g>;
 })}

 {grid.zeros.map(z=>{
  const lineY=h-bottom-z.at*(h-top-bottom);
  return <g key={z.at}>
   <line data-zero="" x1={z.split&&z.right?left+plot/2:left} x2={z.split&&z.left?left+plot/2:w-right}
     y1={lineY} y2={lineY} stroke="var(--ws-text-muted)" strokeDasharray="5 3"/>
   {z.left&&<text x={left-10} y={lineY+4} textAnchor="end" className="bi-axis">0 {axisUnit}</text>}
   {z.right&&<text x={w-right+9} y={lineY+4} className="bi-axis">0 {rightUnit}</text>}
  </g>;
 })}

 {stacked?points.map((p,i)=>{let level=0,cell=barWidth,barX=left+i*cell;
  const unavailable=series.every(s=>p.values[s.key]===null||p.values[s.key]===undefined);
  const partial=!unavailable&&series.some(s=>p.values[s.key]===null||p.values[s.key]===undefined);
  return <g key={p.day}>{unavailable?<rect x={barX+1} y={top} width={Math.max(0,cell-2)} height={h-bottom-top} fill="#475569" opacity=".07" stroke="#64748b" strokeDasharray="4 5"/>:series.map(s=>{if(p.values[s.key]==null)return null;const raw=p.values[s.key]??0,v=Math.max(0,raw),start=level;level+=v;
   const bandTop=y(level),bandHeight=Math.max(0,y(start)-bandTop);
   const percentage=chartNumber(raw,"%",false);
   return <g key={s.key} aria-label={s.label + " · " + percentage}>
    <rect x={barX} y={bandTop} width={cell} height={bandHeight} fill={s.color} stroke="#64748b" strokeOpacity=".34" strokeWidth=".35"/>
    {insidePercent&&bandHeight>=12&&cell>=(fit?42:32)&&<text x={barX+cell/2} y={bandTop+bandHeight/2}
      dominantBaseline="central" textAnchor="middle" className="bi-bar-percent">{chartNumber(raw,"%",true)}</text>}
   </g>;
  })}
  {!unavailable&&<rect x={barX+.5} y={y(100)+.5} width={Math.max(0,cell-1)} height={Math.max(0,y(0)-y(100)-1)} fill="none" stroke={partial?'#e6bb69':'#91a4c5'} strokeDasharray={partial?'5 4':undefined} strokeOpacity=".65"/>}</g>;
 }):series.map(s=>{
  const segments:Array<Array<[number,number]>>=[];let current:Array<[number,number]>=[];
  for(let i=0;i<points.length;i++){const value=points[i].values[s.key];if(value===null||value===undefined){if(current.length)segments.push(current);current=[];continue;}current.push([x(i),y(value,s.unit)]);}
  if(current.length)segments.push(current);
  return <g key={s.key}>{segments.map((seg,j)=>{const d=seg.map(([a,b],k)=>(k?'L':'M')+a+','+b).join(' ');
   const baseline=Math.max(top,Math.min(h-bottom,y(0,s.unit))),area=`${d} L${seg.at(-1)![0]},${baseline} L${seg[0][0]},${baseline} Z`;
   return <g key={j}>{!lineOnly&&<><path d={area} fill={`url(#${id+s.key})`} clipPath={`url(#${id+s.key+'positive'})`}/>
   <path d={area} fill={`url(#${id+s.key+'negative'})`} clipPath={`url(#${id+s.key+'negative-clip'})`}/></>}
   <path d={d} fill="none" stroke={s.color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
   {(!lineOnly||s.negativeColor)&&<path d={d} fill="none" stroke={s.negativeColor??'#ef4444'} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" clipPath={`url(#${id+s.key+'negative-clip'})`}/>}
   </g>})}
   {/* A line segment containing a single observed day has no visible stroke.
       Render an explicit point for every confirmed observation, including
       isolated days separated by unknown campaign metrics. */}
   {points.map((p,i)=>{const v=p.values[s.key];return v==null||!Number.isFinite(v)?null:
    <circle key={p.day} cx={x(i)} cy={y(v,s.unit)} r={fit&&barWidth<9?1.5:3} fill={s.color} stroke="#0d1729" strokeWidth={fit&&barWidth<9?0:1.2}/>;})}
   </g>;
 })}
 {points.map((p,i)=>!showDate(i)?null:<text className="bi-axis" x={x(i)} y={h-12} textAnchor="middle" key={p.day}>{p.day.slice(8)}.{p.day.slice(5,7)}</text>)}
 {selected&&active!==null&&<g pointerEvents="none">
  {stacked&&<rect x={x(active)-barWidth/2} y={top} width={barWidth} height={h-bottom-top} fill="none" stroke="#d6e4ff" strokeWidth="2" strokeOpacity=".9"/>}
  {!stacked&&<><line x1={x(active)} x2={x(active)} y1={top} y2={h-bottom} stroke="#b9c9e6" opacity=".55" strokeDasharray="3 4"/>
   {series.map(s=>selected.values[s.key]===null||selected.values[s.key]===undefined?null:<circle key={s.key} cx={x(active)} cy={y(selected.values[s.key]!,s.unit)} r="5" fill={s.color} stroke="#0d1729" strokeWidth="2"/>)}</>}
 </g>}
 {!points.length&&<text x={w/2} y={h/2} textAnchor="middle" className="bi-axis">Нет подтверждённых данных</text>}
 </svg>
 {stacked&&!insidePercent&&selected&&active!==null&&<div className="bi-structure-backdrop" role="status" aria-live="off">
  <div className="bi-structure-modal">
   <div className="bi-structure-head"><span>Структура финансового результата</span><strong>{selected.day.split('-').reverse().join('.')}</strong></div>
   <div className="bi-structure-metrics">{series.map(item=>{
    const percent=selected.values[item.key];
    return <div className="bi-structure-metric" key={item.key}>
     <div className="bi-structure-metric-label"><i style={{background:item.color}} aria-hidden="true"/><span>{item.label}</span></div>
     <strong>{percent===null||percent===undefined?'Нет данных':chartNumber(percent,"%",true,item.key)}</strong>
    </div>;
   })}</div>
  </div>
 </div>}
 {(!stacked||insidePercent)&&selected&&active!==null&&<div className="bi-tooltip" role="status" style={{left:Math.max(8,Math.min(w-235,x(active)+14)),top:12}}>
 <time>{selected.day.split('-').reverse().join('.')}</time>
 {series.map(s=><div key={s.key}><span><i style={{background:s.color}}/>{s.label}</span><b>{chartNumber(selected.values[s.key]??null,s.unit??unit,true,s.key)}</b></div>)}</div>}
 {missing&&<span className="bi-screenreader">Некоторые дни ещё не получены из источника, пропуски не заменены нулями.</span>}
 </div></div>;
}
