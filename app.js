'use strict';
const $=id=>document.getElementById(id), encoder=new TextEncoder(),decoder=new TextDecoder()
let paired=false, ws=null, current='', activeView='gate', snapshot=null, busy=false, reading=false, retryTimer, delay=1200,toastTimer, lastHash='', userClosed=false, tick=0
const drafts=new Map()
function show(name){
  activeView=name
  for(const id of ['gate','home','chat'])$(id).hidden=name!==id
  $('brand').hidden=name==='chat'
  $('back').hidden=$('title').hidden=name!=='chat'
}
function status(text,online=false){
  $('status').classList.toggle('online',online);$('status').lastElementChild.textContent=text
}
function toast(text){clearTimeout(toastTimer);$('toast').textContent=text;$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,4200)}
function gate(title,text,retry=false){
  show('gate');$('gate').querySelector('h1').textContent=title;$('gate').querySelector('p').textContent=text;$('retry').hidden=!retry
}
function el(name,cls,text){const a=document.createElement(name);a.className=cls;a.textContent=text;return a}
function ago(ts){
  let seconds=Date.now()/1000-ts
  if(seconds<60)return '刚刚'
  if(seconds<3600)return Math.floor(seconds/60)+' 分钟前'
  if(seconds<86400)return Math.floor(seconds/3600)+' 小时前'
  let d=new Date(ts*1000);return (d.getMonth()+1)+' 月 '+d.getDate()+' 日'
}
const labels={desktop:'电脑原对话',mobile:'手机新建',cli:'命令行',exec:'命令行任务',fork:'分叉',other:'其他会话'}
let historyOpen=false
function subtitle(t){
  return [labels[t.kind],t.folder,t.id?.slice(-6)].filter(Boolean).join(' · ')
}
function renderList(threads){
  const frag=document.createDocumentFragment(),extra=document.createElement('details')
  extra.open=historyOpen
  extra.ontoggle=()=>{if(extra.isConnected)historyOpen=extra.open}
  const summary=el('summary','','')
  extra.append(summary)
  let count=0
  for(const t of threads){
    const b=el('button','thread',''),s=el('span','summary','')
    s.append(el('b','',t.title),el('small','',subtitle(t)));b.append(s,el('time','',ago(t.time)))
    const archivedKind=['exec','fork','cli'].includes(t.kind)
    b.onclick=()=>openChat(t.id)
    if(archivedKind){extra.append(b);count++}else frag.append(b)
  }
  if(!threads.length)frag.append(el('p','empty','还没有对话，点右上角开始吧。'))
  if(count){summary.textContent='分叉与命令行（'+count+'）';frag.append(extra)}
  $('list').replaceChildren(frag)
}
const original=el('button','original','回到原对话')
original.hidden=true
$('chat').prepend(original)
original.onclick=()=>{
  const target=snapshot?.originalId
  if(!target||busy||!paired)return
  if(dirty.has(current)){clearTimeout(draftTimer);saveDraft(current,$('input').value)}
  drafts.set(current,$('input').value)
  openChat(target)
}
// All transfers and draft edits use the authenticated, encrypted request channel.
const picks=new Map(),prefs=new Map(),versions=new Map(),dirty=new Set(),conflicts=new Map()
let enabled=false,draftTimer,draftWrites=Promise.resolve(),downloadURL='',pushAvailable=false
const chosen=()=>picks.get(current)||[]
const sizeLabel=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':Math.ceil(n/1024)+' KB'
function progress(text){$('progress').hidden=!text;$('progress').textContent=text}
function drawFiles(){
  const bar=$('attachments');bar.replaceChildren();bar.hidden=!chosen().length
  for(const f of chosen()){
    const b=el('button','','');b.type='button';b.disabled=busy
    b.append(el('span','',f.name),document.createTextNode('  '+sizeLabel(f.size)+'  ×'))
    b.setAttribute('aria-label','移除 '+f.name)
    b.onclick=()=>{if(!busy){picks.set(current,chosen().filter(x=>x!==f));drawFiles();updateInput()}}
    bar.append(b)
  }
}
$('pick').onclick=()=>$('picker').click()
$('picker').onchange=()=>{
  const files=chosen().concat(Array.from($('picker').files));$('picker').value=''
  if(files.length>4||files.some(f=>!f.size||f.size>12582912)||files.reduce((n,f)=>n+f.size,0)>25165824){toast('最多 4 个附件，每个 1 字节至 12 MB，合计不超过 24 MB。');return}
  picks.set(current,files);drawFiles();updateInput()
}
function encodeFile(b){
  let s=''
  for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192))
  return btoa(s)
}
async function transfer(id,files,keys){
  const total=files.reduce((a,b)=>a+b.size,0)
  let sent=0
  for(const f of files){
    progress('正在上传 '+f.name)
    const {key}=await ask({op:'uploadStart',id,name:f.name,size:f.size})
    if(!key)throw Error('电脑端需要升级后才能发送附件。')
    keys.push(key)
    for(let i=0;i<f.size;i+=49152){
      const part=new Uint8Array(await f.slice(i,i+49152).arrayBuffer())
      const r=await ask({op:'uploadChunk',id,key,offset:i,data:encodeFile(part)})
      if(r.offset!==i+part.length)throw Error('传输中断，请重新发送。')
      sent+=part.length;progress('上传中 · '+Math.round(sent/total*100)+'%')
    }
  }
}
function sheet(title){
  if(downloadURL){URL.revokeObjectURL(downloadURL);downloadURL=''}
  $('sheetTitle').textContent=title
  const body=$('sheetBody');body.replaceChildren()
  if(!$('sheet').open)$('sheet').showModal()
  return body
}
$('dismiss').onclick=()=>$('sheet').close()
$('sheet').onclose=()=>{if(downloadURL)URL.revokeObjectURL(downloadURL);downloadURL='';$('sheetBody').replaceChildren()}
const effortLabels={none:'关闭',minimal:'最少',low:'低',medium:'中',high:'高',xhigh:'很高',max:'最大',ultra:'超高',persistent:'持续'}
function drawTools(t){
  $('tools').hidden=!enabled;$('pick').hidden=!enabled
  const p=prefs.get(current)
  $('chooseModel').textContent=p?.model?(p.model+' · '+(effortLabels[p.effort]||'默认')):'跟随对话'
  $('chooseModel').classList.toggle('on',!!p?.model)
  $('outputs').hidden=!t.files?.length;$('outputs').textContent='文件 '+(t.files?.length||0)
  $('stopPC').hidden=!t.sharedTurn
  $('draftToggle').classList.toggle('on',!!p?.sync)
  $('draftToggle').textContent=p?.sync?'草稿同步中':'同步草稿'
  $('conflict').hidden=!conflicts.has(current)
}
$('chooseModel').onclick=async()=>{
  const body=sheet('模型与推理强度'),id=current
  body.append(el('p','','正在查询电脑端可用模型…'))
  try{
    const {models}=await ask({op:'models'})
    if(!models?.length)throw Error('电脑端暂未返回可用模型。')
    if(id!==current||!$('sheet').open)return
    const old=prefs.get(id)||{},m=el('select','',''),e=el('select','','')
    m.id='modelSelect';e.id='effortSelect'
    m.add(new Option('跟随对话',''))
    for(const x of models)m.add(new Option(x.name||x.id,x.id))
    m.value=models.some(x=>x.id===old.model)?old.model:''
    m.onchange=()=>{
      e.replaceChildren(new Option('默认',''));e.disabled=!m.value
      for(const v of models.find(x=>x.id===m.value)?.efforts||[])e.add(new Option(effortLabels[v]||v,v))
      if(old.model===m.value&&old.effort)e.value=old.effort
    }
    m.onchange()
    const save=el('button','solid','应用到此对话')
    save.onclick=()=>{prefs.set(id,{...old,model:m.value,effort:e.value});drawTools(snapshot);$('sheet').close()}
    const a=el('label','','模型'),b=el('label','','推理强度');a.htmlFor=m.id;b.htmlFor=e.id
    body.replaceChildren(a,m,b,e,el('p','','仅影响手机直接启动的任务。电脑原对话排队时请选“跟随对话”。'),save)
  }catch(e){body.textContent=e.message}
}
$('outputs').onclick=()=>{
  const body=sheet('对话文件')
  for(const f of snapshot.files||[]){
    const b=el('button','resultFile','')
    b.append(el('span','fileName',f.name),el('small','',sizeLabel(f.size)))
    b.onclick=()=>preview(f,current);body.append(b)
  }
}
async function preview(file,id){
  const body=sheet(file.name),heading=el('p','','正在读取…')
  body.append(heading)
  try{
    let offset=0,kind,parts=[]
    do{
      const r=await ask({op:'download',key:file.key,id,offset})
      if(!heading.isConnected||!$('sheet').open)return
      if(r.offset!==offset||r.size!==file.size||r.size>12582912)throw Error('文件已变更，请刷新。')
      if(!offset)kind=r.kind
      const bytes=Uint8Array.from(atob(r.data),c=>c.charCodeAt(0))
      if(!bytes.length&&file.size)throw Error('文件传输中断。')
      parts.push(bytes);offset+=bytes.length;heading.textContent='读取中 '+Math.round(offset/Math.max(file.size,1)*100)+'%'
    }while(offset<file.size)
    const blob=new Blob(parts,{type:kind})
    downloadURL=URL.createObjectURL(blob)
    heading.textContent=sizeLabel(file.size)
    if(['image/jpeg','image/png','image/webp','image/gif'].includes(kind)){
      const img=el('img','','');img.alt=file.name;img.src=downloadURL;body.append(img)
    }else if(kind==='text/plain'){
      const text=await blob.slice(0,200000).text()
      if(!heading.isConnected)return
      body.append(el('pre','',text+(file.size>200000?'\n…仅预览前 200 KB':'')))
    }else if(kind==='application/pdf'){
      const open=el('a','solid','打开 PDF 预览');open.href=downloadURL;open.target='_blank';open.rel='noopener noreferrer';body.append(open)
    }else heading.textContent+=' · 请下载后用本机应用打开'
    const save=el('a','solid','下载到本机');save.href=downloadURL;save.download=file.name;body.append(save)
  }catch(e){heading.textContent=e.message}
}
$('stopPC').onclick=()=>{if(snapshot?.sharedTurn&&confirm('确定停止电脑端正在执行的这轮任务？'))act('stopDesktop',{turn:snapshot.sharedTurn})}

function syncView(t){
  if(!t.draft||!prefs.get(t.id)?.sync||t.id!==current)return
  const id=t.id,d=t.draft,known=versions.get(id)
  if(known===d.rev)return
  if(dirty.has(id)&&d.text!==$('input').value){conflicts.set(id,d);$('conflict').hidden=false;return}
  versions.set(id,d.rev);$('input').value=d.text;drafts.set(id,d.text);resize()
}
function saveDraft(id,value){
  if(!prefs.get(id)?.sync||conflicts.has(id))return draftWrites
  dirty.add(id)
  draftWrites=draftWrites.then(async()=>{
    if(!paired||conflicts.has(id)||!prefs.get(id)?.sync)return
    const res=await ask({op:'draft',id,text:value,rev:versions.get(id)??0})
    if(res.conflict){conflicts.set(id,res);if(current===id)$('conflict').hidden=false;return}
    versions.set(id,res.rev)
    if((current===id?$('input').value:drafts.get(id))===value)dirty.delete(id)
  }).catch(()=>toast('草稿同步中断，手机内容已保留。'))
  return draftWrites
}
function textChanged(){
  resize();updateInput()
  const id=current,v=$('input').value;drafts.set(id,v)
  if(!prefs.get(id)?.sync)return
  dirty.add(id);clearTimeout(draftTimer);draftTimer=setTimeout(()=>saveDraft(id,v),450)
}
$('draftToggle').onclick=async()=>{
  const id=current,p=prefs.get(id)||{}
  if(!p.sync&&!confirm('与电脑上的 Pocket Codex 草稿窗口同步此对话的文字？草稿保留在当前程序内存中，附件不会同步。'))return
  if(p.sync){
    clearTimeout(draftTimer);await draftWrites
    try{await ask({op:'draftOff',id,rev:versions.get(id)??0})}
    catch(e){toast(e.message);return}
  }
  prefs.set(id,{...p,sync:!p.sync});conflicts.delete(id);dirty.delete(id)
  clearTimeout(draftTimer);versions.delete(id)
  if(!p.sync){
    if($('input').value)dirty.add(id)
    if(snapshot.draft?.text)syncView(snapshot)
    else{versions.set(id,snapshot.draft?.rev??0);await saveDraft(id,$('input').value)}
  }
  drawTools(snapshot);updateInput()
}
$('keepLocal').onclick=()=>{
  versions.set(current,conflicts.get(current).rev);conflicts.delete(current);drawTools(snapshot);saveDraft(current,$('input').value)
}
$('useRemote').onclick=()=>{
  const draft=conflicts.get(current);dirty.delete(current);conflicts.delete(current);versions.delete(current)
  syncView({id:current,draft});drawTools(snapshot);updateInput()
}

function updateInput(){
  let state=snapshot?.state,running=state==='running'
  const queue=state==='desktop'&&snapshot?.canQueue
  const writable=queue||['idle','unknown','changed'].includes(state)
  $('input').disabled=busy||!paired||(!writable&&!running&&state!=='queued')
  $('send').setAttribute('aria-label',queue?'排队发送':'发送')
  $('send').hidden=running;$('stop').hidden=!running
  $('stop').disabled=busy||!paired
  $('send').disabled=busy||!paired||!writable||(!$('input').value.trim()&&!chosen().length)
  for(const k of ['pick','chooseModel','draftToggle','stopPC','outputs'])$(k).disabled=busy||!paired
  $('back').disabled=busy
  original.disabled=busy||!paired
  $('new').disabled=busy||!paired
  $('deny').disabled=$('allow').disabled=busy||!paired
  $('input').placeholder=queue?'发送后排到当前任务之后…':state==='queued'?'等待电脑端接收…':running?'正在执行…':'给 Codex 发消息…'
}
function resize(){$('input').style.height='auto';$('input').style.height=Math.min(130,$('input').scrollHeight)+'px'}
function renderChat(t,first=false){
  snapshot=t;syncView(t);drawTools(t);if(first)drawFiles();const log=$('log')
  $('title').firstElementChild.textContent=t.title;$('title').lastElementChild.textContent=subtitle(t)
  original.hidden=!t.originalId
  const atEnd=first||log.scrollHeight-log.scrollTop-log.clientHeight<80
  let hash=JSON.stringify(t.items)
  if(first||hash!==lastHash){
    lastHash=hash
    const frag=document.createDocumentFragment()
    for(const m of t.items){
      const part=el('div','msg '+m.role,'')
      m.text.split(/\x60\x60\x60/).forEach((s,i)=>{
        if(i%2)part.append(el('pre','',s.replace(/^[\w+-]*\n/,'').trimEnd()))
        else part.append(document.createTextNode(s))
      })
      frag.append(part)
    }
    if(!t.items.length)frag.append(el('p','empty',t.state==='running'?'正在等待回复…':'想让 Codex 做什么？'))
    log.replaceChildren(frag)
  }
  const a=t.approval
  $('permission').hidden=!a
  if(a){$('permission').querySelector('b').textContent='请求批准'+a.kind;$('permission').querySelector('pre').textContent=a.detail}
  let hint={desktop:t.sharedTurn?'已连接电脑任务，可排队发送下一条。':t.canQueue?'电脑正在执行。现在发送会排队，审批请在电脑处理。':'电脑端正在执行，完成后可在这里继续。',running:'Codex 正在处理…'}[t.state]||t.notice||(t.kind==='fork'?'当前是分叉，消息只发往这条分叉。':'')
  $('hint').hidden=!hint||!!a;$('hint').textContent=hint||''
  updateInput()
  if(atEnd)requestAnimationFrame(()=>log.scrollTop=log.scrollHeight)
}
let ask=async()=>{throw Error('尚未连接')}
async function refresh(){
  if(reading||busy||!paired||document.hidden)return
  reading=true
  const id=current
  try{
    if(id){
      const t=await ask({op:'read',id})
      if(id===current&&!busy)renderChat(t)
    }else{
      const r=await ask({op:'list'})
      if(!current&&!busy)renderList(r.threads)
    }
  }catch(e){if(paired)toast(e.message)}finally{reading=false}
}
async function openChat(id){
  if(busy||!paired)return
  busy=true;updateInput()
  try{
    const t=await ask(id?{op:'read',id}:{op:'new'})
    if(id&&id!==t.id)throw Error('会话编号不匹配，请回到列表重试。')
    current=t.id;show('chat');$('input').value=drafts.get(current)||'';resize();renderChat(t,true)
  }catch(e){toast(e.message)}finally{busy=false;updateInput()}
}
$('back').onclick=()=>{
  if(busy)return
  if(dirty.has(current)){clearTimeout(draftTimer);saveDraft(current,$('input').value)}
  drafts.set(current,$('input').value);current='';snapshot=null;show('home');refresh()
}
$('new').onclick=()=>openChat('')
$('input').oninput=textChanged
async function act(op,extra={}){
  if(busy||!current||!paired)return
  busy=true;updateInput();const id=current,keys=[],files=chosen(),pref=prefs.get(id)||{}
  try{
    if(op==='send'){
      clearTimeout(draftTimer)
      if(pref.sync){
        if(dirty.has(id))await saveDraft(id,$('input').value)
        await draftWrites
        if(conflicts.has(id))throw Error('请先选择要保留的草稿。')
        extra.draftRev=versions.get(id)??0
      }
      if(files.length){await transfer(id,files,keys);extra.attachments=keys}
      if(pref.model){extra.model=pref.model;extra.effort=pref.effort}
    }
    const result=await ask({op,id,...extra})
    if(op==='send'){
      picks.delete(id);drawFiles()
      if(result.draft&&!result.draft.conflict)versions.set(id,result.draft.rev)
    }
    if(op==='send'&&$('input').value.trim()===extra.text){$('input').value='';drafts.delete(id);resize()}
    if(op==='send')renderChat({...snapshot,state:result.queued?'queued':'running',notice:result.queued?'已排队，等待电脑端接收。':'',draft:undefined,items:[...snapshot.items,{role:'me',text:[extra.text,...files.map(f=>f.name)].filter(Boolean).join('\n')}]})
  }catch(e){
    toast(e.message)
    if(paired)for(const key of keys)ask({op:'uploadCancel',id,key}).catch(()=>{})
  }
  finally{busy=false;progress('');drawFiles();updateInput();refresh()}
}
$('compose').onsubmit=e=>{e.preventDefault();if(!$('send').disabled)act('send',{text:$('input').value.trim(),queue:snapshot?.canQueue===true})}
$('input').onkeydown=e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();$('compose').requestSubmit()}}
$('stop').onclick=()=>act('stop')
$('allow').onclick=()=>act('decide',{key:snapshot.approval.key,decision:'accept'})
$('deny').onclick=()=>act('decide',{key:snapshot.approval.key,decision:'decline'})
const pageURL=new URL('./',location.href).href
const isPages=/^[a-z0-9-]+\.github\.io$/i.test(location.hostname)
const isTunnel=/^[a-z0-9-]+\.trycloudflare\.com$/i.test(location.hostname)
const fragment=location.hash.slice(1)
if(fragment)history.replaceState(null,'',location.pathname)
const scan=isPages && /^pc3=([a-f0-9]{20,64})\.([\w-]{43})$/.exec(fragment)
let raw=scan?scan[2]:isTunnel?fragment:'',gist=scan?scan[1]:'',record=null,connecting=false
let lastURL='',nextRead=0,latest=0,fetchError=''
const validKey=s=>/^[\w-]{43}$/.test(s)
const bytes=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0))
const aes=(buf,modes)=>crypto.subtle.importKey('raw',buf,'AES-GCM',false,modes)
async function boxKey(b){
  const a=encoder.encode('pocket/gist/key/3/'),all=new Uint8Array(a.length+b.length)
  all.set(a);all.set(b,a.length)
  return aes(await crypto.subtle.digest('SHA-256',all),['decrypt'])
}
function dbOp(action,value){
  return new Promise((resolve,reject)=>{
    const opening=indexedDB.open('pocket-codex-v3:'+pageURL,1)
    opening.onupgradeneeded=()=>opening.result.createObjectStore('pair')
    opening.onerror=()=>reject(opening.error)
    opening.onsuccess=()=>{
      const db=opening.result,tx=db.transaction('pair',action==='get'?'readonly':'readwrite'),s=tx.objectStore('pair')
      let r
      try{r=action==='get'?s.get('device'):action==='del'?s.delete('device'):s.put(value,'device')}catch(e){db.close();reject(e);return}
      tx.oncomplete=()=>{db.close();resolve(r.result)}
      tx.onabort=()=>{db.close();reject(tx.error)}
    }
  })
}
async function remember(info){
  if(!isPages||!gist||!validKey(info.issued)||!Number.isSafeInteger(info.until))throw Error('无效配对')
  const b=bytes(info.issued)
  record={key:await aes(b,['encrypt','decrypt']),box:await boxKey(b),gist,until:info.until,latest:0}
  raw='';latest=0;nextRead=0
  try{
    await dbOp('set',record)
    toast('已配对 30 天。下次直接打开这个固定网址。')
    if(navigator.storage?.persist)navigator.storage.persist().catch(()=>{})
  }catch{$('saveTip').textContent='浏览器未保存凭据。请使用普通浏览模式，在电脑上撤销后重新配对。'}
  $('saveTip').hidden=false
}
async function discover(box){
  if(!isPages||!/^[a-f0-9]{20,64}$/.test(gist))throw Error('请扫描电脑上的配对二维码。')
  if(Date.now()<nextRead){
    if(lastURL)return lastURL
    throw Error(fetchError||'等待重试，请稍后再试。')
  }
  nextRead=Date.now()+70000
  const abort=new AbortController(),to=setTimeout(()=>abort.abort(),12000)
  try{
    const r=await fetch('https://api.github.com/gists/'+gist+'?pc='+Date.now(),{signal:abort.signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store'})
    if(!r.ok){
      if(r.status===403||r.status===429){
        const reset=Number(r.headers.get('x-ratelimit-reset'))*1000
        nextRead=Math.max(nextRead,Math.min(Date.now()+3600000,reset||Date.now()+120000))
        throw Error('GitHub 限流或拒绝访问，稍后会自动重试。')
      }
      throw Error('无法读取 Secret Gist，请检查电脑端的配置和网络。')
    }
    const m=await r.json(),f=m.files?.['pocket-codex.json']
    if(m.public!==false||m.id!==gist||!f||f.truncated||typeof f.content!=='string'||f.content.length>4096)throw Error('Gist 文件无效，请检查电脑端。')
    let doc
    try{
      const content=JSON.parse(f.content)
      if(content.v!==3)throw Error()
      const b=bytes(content.box)
      const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:b.slice(0,12),additionalData:encoder.encode('pc3|'+pageURL+'|'+gist)},box,b.slice(12))
      doc=JSON.parse(decoder.decode(clear))
    }catch{throw Error('无法验证地址，可能已撤销配对。请确认电脑显示地址已更新。')}
    if(!/^https:\/\/[a-z0-9-]{1,63}\.trycloudflare\.com$/.test(doc.url)||doc.until!==(record?.until||0)||!Number.isSafeInteger(doc.at)||doc.at<Date.now()-31*86400000||doc.at>Date.now()+300000||doc.at<latest)throw Error('地址已过期或不匹配，请检查设备时间和配对。')
    latest=doc.at;lastURL=doc.url;fetchError=''
    if(record&&record.latest<latest){
      record.latest=latest
      try{await dbOp('set',record)}catch{}
    }
    return doc.url
  }catch(e){
    fetchError=e.name==='Error'?e.message:'GitHub 暂时不可达，请检查网络。'
    throw Error(fetchError)
  }finally{clearTimeout(to)}
}
async function prepare(){
  if(window.top!==window.self){gate('请直接打开网页','此页面不能嵌入其他网站。');return}
  if(isPages&&!scan){
    try{record=await dbOp('get')}catch{}
    if(record){gist=record.gist;latest=record.latest||0}
  }
  await connect()
}

$('pushToggle').onclick=async()=>{
  const btn=$('pushToggle')
  if(!paired||!isPages||!pushAvailable)return
  btn.disabled=true
  try{
    if(btn.classList.contains('on')){
      await ask({op:'pushOff'})
      btn.classList.remove('on');btn.textContent='开启任务通知'
      const reg=await navigator.serviceWorker?.getRegistration(pageURL)
      if(reg?.scope===pageURL)await (await reg.pushManager.getSubscription())?.unsubscribe()
      toast('已关闭任务通知。');return
    }
    if(!('serviceWorker' in navigator)||!('Notification' in window)||!('PushManager' in window))throw Error('此浏览器不支持推送。iPhone 请先添加到主屏幕，再从图标打开。')
    if(await Notification.requestPermission()!=='granted')throw Error('请在浏览器设置中允许通知。')
    const reg=await navigator.serviceWorker.register('./notify.js',{scope:'./'})
    await navigator.serviceWorker.ready
    const {key}=await ask({op:'pushKey'})
    let sub=await reg.pushManager.getSubscription()
    if(sub&&encodeFile(new Uint8Array(sub.options.applicationServerKey)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')!==key){
      await sub.unsubscribe();sub=null
    }
    if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes(key)})
    await ask({op:'pushOn',subscription:sub.toJSON()})
    btn.classList.add('on');btn.textContent='任务通知已开启'
    toast('手机发起的任务结束时会提醒你，通知不含聊天正文。')
  }catch(e){toast(e.name==='Error'?e.message:'订阅失败，请检查浏览器通知权限和网络。')}
  finally{btn.disabled=false}
}

function expired(){
  userClosed=true;paired=false;raw='';record=null;current='';snapshot=null;drafts.clear();picks.clear();prefs.clear();dirty.clear();conflicts.clear();versions.clear();clearTimeout(draftTimer);$('sheet').close();$('attachments').replaceChildren()
  $('log').replaceChildren();$('list').replaceChildren();$('input').value=''
  $('permission').querySelector('pre').textContent=''
  if(isPages)dbOp('del').catch(()=>{});status('未配对');gate('需要重新配对','配对已到期或被撤销。请扫描电脑上的新二维码。')
}
async function connect(){
  clearTimeout(retryTimer)
  if(window.top!==window.self||connecting||ws&&ws.readyState<=1)return
  if(record&&record.until*1000<=Date.now()){expired();return}
  if(!record&&!validKey(raw)){status('未配对');gate('连接你的电脑','请用手机相机扫描电脑上的配对二维码。');return}
  if(!window.crypto?.subtle){status('无法连接');gate('请使用系统浏览器','请在 Safari 或 Chrome 中打开完整的扫码链接。');return}
  userClosed=false;status('连接中')
  if(activeView==='gate')gate('正在连接电脑','请保持电脑端程序运行。')
  connecting=true
  let key,target
  try{
    key=record?record.key:await aes(bytes(raw),['encrypt','decrypt'])
    target=isPages?await discover(record?record.box:await boxKey(bytes(raw))):location.origin
  }catch(e){
    status('暂时离线')
    gate('地址查询失败',e.message,true)
    retryTimer=setTimeout(connect,Math.max(5000,nextRead-Date.now()))
    return
  }finally{connecting=false}
  let challenge='',seq=0,recv=0,chain=Promise.resolve(),reads=Promise.resolve(),pending=new Map()
  const socket=new WebSocket('wss://'+new URL(target).host+'/ws');ws=socket;socket.binaryType='arraybuffer'
  const timer=setTimeout(()=>{if(!paired)socket.close()},17000)
  ask=(msg)=>new Promise((resolve,reject)=>{
    if(socket.readyState!==1){reject(Error('连接已断开'));return}
    const n=seq++
    const timeout=setTimeout(()=>{socket.close();reject(Error('响应超时，请先确认执行状态。'))},55000)
    pending.set(n,{resolve,reject,timeout})
    chain=chain.then(async()=>{
      const iv=crypto.getRandomValues(new Uint8Array(12))
      const enc=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(challenge+'|in|'+n)},key,encoder.encode(JSON.stringify({...msg,seq:n})))
      let blob=new Uint8Array(12+enc.byteLength);blob.set(iv);blob.set(new Uint8Array(enc),12);socket.send(blob)
    }).catch(()=>socket.close())
  })
  socket.onmessage=e=>{
    if(ws!==socket)return
    if(typeof e.data==='string'&&!challenge){
      challenge=e.data
      ask({op:'hello'}).then(async info=>{
        if(socket!==ws||socket.readyState!==1)return
        if(info.issued)await remember(info)
        if(socket!==ws||socket.readyState!==1)return
        if(info.pushError)toast('上次任务通知发送失败，请检查网络或重新订阅。');enabled=info.features===32;pushAvailable=!!info.push
        $('pushToggle').hidden=!pushAvailable
        $('pushToggle').classList.toggle('on',!!info.subscribed)
        $('pushToggle').textContent=info.subscribed?'任务通知已开启':'开启任务通知'
        paired=true;delay=1200;clearTimeout(timer);status('已连接',true);updateInput()
        if(current){try{const list=await ask({op:'list'});if(!list.threads.some(t=>t.id===current))current=''}catch{current=''}}
        show(current?'chat':'home')
        await refresh()
      }).catch(()=>{})
      return
    }
    reads=reads.then(async()=>{
      const buf=new Uint8Array(e.data)
      const dec=await crypto.subtle.decrypt({name:'AES-GCM',iv:buf.slice(0,12),additionalData:encoder.encode(challenge+'|out|'+recv++)},key,buf.slice(12))
      const d=JSON.parse(decoder.decode(dec)),p=pending.get(d.seq)
      if(p){clearTimeout(p.timeout);pending.delete(d.seq);if(d.result.error)p.reject(Error(d.result.error));else p.resolve(d.result)}
    }).catch(()=>socket.close())
  }
  socket.onclose=e=>{
    clearTimeout(timer)
    for(const p of pending.values()){clearTimeout(p.timeout);p.reject(Error('连接已断开，请在重连后确认任务状态。'))}
    pending.clear();if(ws!==socket)return
    paired=false;updateInput();status('已断开')
    if(e.code===4001){expired();return}
    if(e.code===4002){userClosed=true;gate('另一页面已连接','请只保留一个控制页面，或点下方按钮切回。',true);return}
    if(e.code===4004){userClosed=true;gate('保存失败','请检查 Windows 本地应用数据目录的写入权限。');return}
    if(activeView==='gate')gate('暂时连不上电脑',record?'等待电脑上线并更新地址。若已撤销配对，请扫描新二维码。':'请确认程序正在运行，并使用当前二维码。',true)
    if(!document.hidden){
      retryTimer=setTimeout(connect,delay);delay=Math.min(20000,delay*1.6)
    }
  }
}
$('retry').onclick=()=>{if(nextRead<Date.now()+62000)nextRead=0;connect()}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!userClosed){if(!paired)connect();else refresh()}})
setInterval(()=>{tick++;if(record&&record.until*1000<=Date.now()){if(ws)ws.close();expired();return}if(!paired||document.hidden||busy)return
  if(current&&(['desktop','running','unknown','queued'].includes(snapshot?.state)||tick%2===0)||tick%6===0)refresh()
},1800)
prepare().catch(()=>gate('连接失败','请重新扫码或使用系统浏览器打开。',true))
