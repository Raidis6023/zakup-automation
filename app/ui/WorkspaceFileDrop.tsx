"use client";

import {useEffect,useState} from "react";
import {createPortal} from "react-dom";
import {droppedFileError,resolveDropTarget} from "./file-drop-rules";
import "./workspace-file-drop.css";

type Candidate={input:HTMLInputElement;zone:HTMLElement;label:string};
type Notice={text:string;error:boolean};

/** Reuse the native file chooser's FileList and change event. Existing
 * import preview, format/size checks, permissions and confirmation stay intact. */
export default function WorkspaceFileDrop(){
  const [notice,setNotice]=useState<Notice|null>(null);
  useEffect(()=>{
    let highlighted:HTMLElement[]=[];
    let timeout:number|undefined;
    function visible(el:HTMLElement){
      if(!el.isConnected||!el.getClientRects().length)return false;
      if(el.closest('[hidden],[inert],[aria-hidden="true"]'))return false;
      const style=window.getComputedStyle(el);
      return style.visibility!=="hidden"&&style.visibility!=="collapse"&&style.display!=="none";
    }
    function candidates():Candidate[]{
      // File selection inside an open modal must never reach a field behind it.
      const modal=Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"],dialog[open]')).filter(visible).at(-1);
      const root=modal??document.querySelector<HTMLElement>(".home-shell > .home-main");
      if(!root)return [];
      return Array.from(root.querySelectorAll<HTMLInputElement>('input[type="file"]')).flatMap(input=>{
        const zone=input.closest<HTMLElement>("[data-file-drop-zone]")??input.labels?.[0]??input;
        // A hidden picker needs a visible, explicitly associated zone/label.
        if(!visible(zone)||input.parentElement?.closest('[hidden],[inert],[aria-hidden="true"]'))return [];
        const label=zone.dataset.fileDropZone??input.getAttribute("aria-label")??zone.textContent?.trim().slice(0,90)??"Выбор файла";
        return [{input,zone,label:label||"Выбор файла"}];
      });
    }
    function choose(all:Candidate[],target:EventTarget|null){
      const hovered=target instanceof Node?all.filter(item=>item.zone.contains(target)):[];
      const direct=hovered.filter(item=>!hovered.some(other=>other.zone!==item.zone&&item.zone.contains(other.zone)));
      return resolveDropTarget(all,direct);
    }
    function isFileDrag(event:DragEvent){
      return Array.from(event.dataTransfer?.types??[]).includes("Files")||Boolean(event.dataTransfer?.files.length);
    }
    function customDrop(event: DragEvent) {
      return event.target instanceof Element &&
        event.target.closest("[data-custom-file-drop]") &&
        !event.target.closest('[aria-modal="true"],dialog[open]');
    }
    function clear(){
      highlighted.forEach(zone=>zone.removeAttribute("data-file-drop-highlight"));
      highlighted=[];
    }
    function show(text:string,error=false){
      window.clearTimeout(timeout);
      setNotice(old=>old?.text===text&&old.error===error?old:{text,error});
      if(error)timeout=window.setTimeout(()=>setNotice(null),5000);
    }
    function over(event:DragEvent){
      if(!isFileDrag(event))return;
      if(customDrop(event)){clear();setNotice(null);return;}
      event.preventDefault();
      event.stopPropagation();
      const all=candidates(),target=choose(all,event.target);
      const usable=all.filter(item=>!item.input.matches(":disabled"));
      const canDrop=target&&!target.input.matches(":disabled");
      if(event.dataTransfer)event.dataTransfer.dropEffect=canDrop?"copy":"none";
      clear();
      highlighted=[...new Set(usable.map(item=>item.zone))];
      for(const zone of highlighted)zone.dataset.fileDropHighlight=canDrop&&zone===target.zone?"target":"available";
      if(canDrop)show("Отпустите файл: "+target.label);
      else if(usable.length)show("Перетащите файл на подсвеченное поле выбора");
      else if(all.length)show("Дождитесь завершения текущей загрузки");
      else show("На этой странице нет доступного поля загрузки");
    }
    function leave(event:DragEvent){
      if(event.relatedTarget===null){clear();setNotice(null);}
    }
    function onDrop(event:DragEvent){
      if(!isFileDrag(event))return;
      if(customDrop(event)){clear();setNotice(null);return;}
      // Do not navigate to the local file or run a second, legacy drop handler.
      event.preventDefault();
      event.stopPropagation();
      const all=candidates(),target=choose(all,event.target);
      clear();
      if(!target){show(all.length?"Выберите конкретное подсвеченное поле загрузки.":"На этой странице нет поля загрузки.",true);return;}
      if(target.input.matches(":disabled")){show("Поле загрузки сейчас недоступно.",true);return;}
      const files=Array.from(event.dataTransfer?.files??[]);
      const error=droppedFileError(files,target.input.accept,target.input.multiple);
      if(error){show(error,true);return;}
      try{
        const transfer=new DataTransfer();
        files.forEach(file=>transfer.items.add(file));
        target.input.files=transfer.files;
        setNotice(null);
        target.input.dispatchEvent(new Event("input",{bubbles:true}));
        target.input.dispatchEvent(new Event("change",{bubbles:true}));
      }catch{show("Браузер не смог передать файлы. Воспользуйтесь кнопкой выбора файла.",true);}
    }
    function cancel(){clear();setNotice(null);}
    document.addEventListener("dragenter",over,true);
    document.addEventListener("dragover",over,true);
    document.addEventListener("dragleave",leave,true);
    document.addEventListener("drop",onDrop,true);
    document.addEventListener("dragend",cancel,true);
    window.addEventListener("blur",cancel);
    return ()=>{
      document.removeEventListener("dragenter",over,true);
      document.removeEventListener("dragover",over,true);
      document.removeEventListener("dragleave",leave,true);
      document.removeEventListener("drop",onDrop,true);
      document.removeEventListener("dragend",cancel,true);
      window.removeEventListener("blur",cancel);
      window.clearTimeout(timeout);clear();
    };
  },[]);
  return notice?createPortal(<div className="workspace-file-drop-notice" data-error={notice.error}
    role={notice.error?"alert":"status"}>{notice.text}</div>,document.body):null;
}
