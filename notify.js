'use strict'
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()))
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()))
self.addEventListener('push',event=>{
  let info={}
  try{info=event.data.json()||{}}catch{}
  const state=info.status
  const fallback={approval:'有操作等待审批，点此查看。',completed:'任务已完成，点此查看回复。',failed:'任务未完成，点此查看详情。',interrupted:'任务已停止。'}[state]||'任务状态已更新。'
  const title=typeof info.title==='string'&&info.title.trim()?info.title.slice(0,120):'Pocket Codex'
  const body=state==='completed'&&typeof info.body==='string'&&info.body.trim()?info.body.slice(0,340):fallback
  const target=/^[a-f0-9]{32}$/.test(info.target)?info.target:''
  event.waitUntil(self.registration.showNotification(title,{body,data:{target}}))
})
self.addEventListener('notificationclick',event=>{
  event.notification.close()
  event.waitUntil((async()=>{
    const scope=self.registration.scope
    const target=event.notification.data?.target
    const valid=/^[a-f0-9]{32}$/.test(target)
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true})
    const existing=windows.find(c=>c.url.startsWith(scope))
    if(existing){
      if(valid)existing.postMessage({type:'pocket-notice',target})
      return existing.focus()
    }
    return self.clients.openWindow(valid?scope+'#notice='+target:scope)
  })())
})

