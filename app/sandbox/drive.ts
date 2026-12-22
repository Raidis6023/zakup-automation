import { extension, fileError, trail, validName, type Item, type Change, type Snapshot } from "../../lib/ved-documents/model";

// One instance per mounted, authenticated sandbox. No API, persistent storage or production IDs.
export class PreviewDrive {
  private nodes = new Map<string,Item>();
  private urls = new Map<string,string>();
  private bytes = 0;
  private version = 0;
  private revision() {
    this.version = Math.max(Date.now(), this.version + 1);
    return new Date(this.version).toISOString();
  }
  private requireNode(id?: string) {
    const node = id && this.nodes.get(id);
    if (!node) throw Error("Объект не найден в песочнице.");
    return node;
  }
  private validate(name:string, parent:string|null, except?:string) {
    if(!validName(name)) throw Error("Проверьте название.");
    if (parent) {
      const dest = this.requireNode(parent);
      if(dest.size !== null || dest.trashed || trail(this.nodes,parent).some(x=>x.id===except))
        throw Error("Эта папка недоступна для перемещения.");
    }
    for (const node of this.nodes.values()) {
      if(node.id!==except && node.parent===parent && !node.trashed && node.name.toLowerCase()===name.toLowerCase())
        throw Error("В папке уже есть объект с таким именем.");
    }
  }
  private add(name:string,parent:string|null,blob?: Blob,star=false) {
    this.validate(name,parent);
    if (blob && this.bytes+blob.size>50_000_000) throw Error("В песочнице доступно до 50 МБ. Удалите тестовые файлы или сбросьте изменения.");
    const updated=this.revision();
    const id="preview-"+this.version;
    if(blob){
      this.urls.set(id,URL.createObjectURL(blob.slice(0,blob.size,"application/octet-stream")));
      this.bytes+=blob.size;
    }
    this.nodes.set(id,{id,name,parent,updated,added:updated,size:blob?.size??null,star,trashed:false});
    return id;
  }
  seed(){
    if(this.nodes.size) return;
    const order=this.add("Тестовый заказ № 01",null,undefined,true);
    for(const name of ["Инвойсы", "Макеты", "Сертификация", "Фото товара"]) this.add(name,order);
    this.add("Образцы документов",null);
    this.add("Упаковочный лист.csv",order,new Blob(["Артикул,Коробки,Количество\nDEMO-01,5,100\nDEMO-02,2,40"]));
    this.add("Описание заказа.txt",null,new Blob(["ПАНДА · Тестовый заказ № 01\n\nСадовые шланги — 100 шт.\nФитинги — 40 шт.\n\nСодержимое создано только для песочницы."]));
  }
  dispose(){
    for(const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.nodes.clear();
    this.bytes=0;
  }
  private apply(c:Change, canEdit:boolean){
    const favorite = c.op==="star" || c.op==="unstar";
    if (!canEdit && !favorite) throw Error("Только просмотр.");
    if (c.op==="folder") return this.add(c.name?.trim()??"",c.parent??null);
    const node=this.requireNode(c.id);
    if(favorite){
      if(node.trashed) throw Error("Объект удалён.");
      node.star=c.op==="star";
      return;
    }
    if(c.version!==node.updated) throw Error("Объект изменён. Обновите список.");
    if(c.op==="purge"){
      if(!node.trashed || node.size===null) throw Error("Удалять навсегда можно только файлы из корзины.");
      URL.revokeObjectURL(this.urls.get(node.id)!);
      this.urls.delete(node.id);
      this.nodes.delete(node.id);
      this.bytes-=node.size;
      return;
    }
    if(node.trashed !== (c.op==="restore")) throw Error("Объект недоступен.");
    if(c.op==="rename"||c.op==="move"){
      const name=c.op==="rename" ? c.name?.trim()??"" : node.name;
      const parent=c.op==="move" ? c.parent??null : node.parent;
      if(node.size!==null && extension(name)!==extension(node.name)) throw Error("Расширение файла менять нельзя.");
      this.validate(name,parent,node.id);
      Object.assign(node,{name,parent,updated:this.revision()});
      return;
    }
    if(c.op==="restore"||c.op==="trash"){
      if(c.op==="restore") this.validate(node.name,node.parent,node.id);
      node.trashed=c.op==="trash";
      node.updated=this.revision();
    }
  }
  client(canEdit:boolean){
    return {
      loadDrive:async ():Promise<Snapshot>=>{
        this.seed();
        const items=Array.from(this.nodes.values())
          .filter(n=>(canEdit||!n.trashed)&&!trail(this.nodes,n.parent).some(p=>p.trashed))
          .map(n=>({...n}));
        return {canEdit, items};
      },
      upload:async (file:File,parent:string|null)=>{
        if(!canEdit) throw Error("Только просмотр.");
        const problem=fileError(file.name.trim(),file.size);
        if(problem) throw Error(problem);
        this.add(file.name.trim(),parent,file);
      },
      fileUrl:(id:string)=>{
        const url=this.urls.get(id);
        if(!url) throw Error("Тестовый файл недоступен.");
        return url;
      },
      change:async (change:Change)=>{this.apply(change,canEdit)},
    };
  }
}
