self.addEventListener('push',event=>{
 let data={};try{data=event.data?.json()||{}}catch{}
 const title=typeof data.title==='string'?data.title.slice(0,80):'Atelier Manager';
 const body=typeof data.body==='string'?data.body.slice(0,200):'Une activité a été signalée.';
 event.waitUntil(self.registration.showNotification(title,{body,icon:'/icons/atelier-192-v2.png',badge:'/icons/atelier-192-v2.png',data:{url:'/'},silent:false}));
});
self.addEventListener('notificationclick',event=>{event.notification.close();event.waitUntil((async()=>{const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});for(const client of windows){if(new URL(client.url).origin===self.location.origin){await client.focus();return}}await self.clients.openWindow('/')})())});
