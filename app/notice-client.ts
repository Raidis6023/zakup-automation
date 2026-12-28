"use client";
import {defaults,type Prefs,type Kind,allowed} from "@/lib/notifications/model";
export const url="/api/home/notifications";
export const updated="panda:notifications";
let profile:{user:string;prefs:Prefs}|null=null;
export function remember(user:string,prefs:Prefs){profile={user,prefs}}
export function settings(user:string){return profile?.user===user?profile.prefs:defaults}
export function localPush(user:string){
 try{return localStorage.getItem("panda.push")===user}catch{return false}
}
export function refreshNotices(){
 window.dispatchEvent(new Event(updated));
 try{const c=new BroadcastChannel(updated);c.postMessage("refresh");c.close()}catch{/* periodic refresh */}
}
export async function action(input:object){
 const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});
 if(!response.ok||response.redirected)throw Error("Не удалось сохранить изменения");
 refreshNotices();
}
export function ring(volume:number){
 if(!volume)return;
 try{
  const c=new AudioContext(),tone=c.createOscillator(),gain=c.createGain();
  tone.frequency.value=740;
  gain.gain.setValueAtTime(volume/800,c.currentTime);
  gain.gain.exponentialRampToValueAtTime(.0001,c.currentTime+.36);
  tone.connect(gain);gain.connect(c.destination);tone.start();tone.stop(c.currentTime+.4);
  tone.onended=()=>void c.close();
 }catch{/* unavailable until a user gesture */}
}
export function alertOnce(key:string,fn:()=>void){
 const run=()=>{
  try{
   const marker="panda.alert."+key.split(":")[0];
   const recent=JSON.parse(localStorage.getItem(marker)||"[]");
   if(recent.includes(key))return;
   localStorage.setItem(marker,JSON.stringify([key,...recent.slice(0,79)]));
  }catch{/* private mode */}
  fn();
 };
 if(navigator.locks)void navigator.locks.request("panda.alert",run);else run();
}
export function announce(user:string,k:Kind,id:string,title:string,body:string,href:string,urgent=false){
 const p=settings(user);
 if(localPush(user)&&allowed(p,k,"desktop",urgent))return;
 alertOnce(user+":"+id,()=>{
  if(allowed(p,k,"sound",urgent))ring(p.volume);
  if(!document.hidden||!allowed(p,k,"desktop",urgent)||!("Notification" in window)||Notification.permission!=="granted")return;
  try{
   const notice=new Notification(p.preview?title:"ПАНДА",{body:p.preview?body:"Новое уведомление",tag:"panda:"+id,silent:true});
   notice.onclick=()=>{window.focus();window.location.assign(href);notice.close()};
  }catch{/* system notifications unsupported */}
 });
}
