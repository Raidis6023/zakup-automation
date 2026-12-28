self.addEventListener("push",event=>event.waitUntil((async()=>{
 const {id,stamp}=event.data.json();
 if(!/^[a-f0-9-]{36}$/.test(id))return;
 const r=await fetch("/api/home/notifications?push="+id,{credentials:"include",cache:"no-store"});
 if(!r.ok||r.redirected)return;
 const n=await r.json();
 if(n.at!==stamp)return;
 await self.registration.showNotification(n.title,{body:n.body,tag:"panda:"+id,silent:n.silent,data:{href:n.href}});
})()));
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 const target=new URL(event.notification.data.href,self.location.origin);
 if(target.origin===self.location.origin)event.waitUntil(self.clients.openWindow(target.href));
});
