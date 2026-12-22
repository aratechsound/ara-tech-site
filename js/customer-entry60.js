'use strict'
;(()=>{
 const surface=document.currentScript.dataset.surface
 const q=new URLSearchParams(location.search),hash=location.hash.slice(1)
 if((surface==='organizer'&&!hash&&!/^\/event-portal\/?$/.test(location.pathname))||(surface==='contract'&&!hash&&q.get('mode')==='admin-pre-issue')){
  history.replaceState(null,'',location.pathname)
  location.replace('https://casedesk.ara-tech.cc/owner/')
  return
 }
 const code=surface==='schedule'?q.get('token'):hash
 history.replaceState(null,'',location.pathname)
 const valid=surface==='schedule'?q.size===1&&!hash&&/^[A-Za-z0-9_-]{43,128}$/.test(code||''):
  !q.size&&['contract','staff','organizer'].includes(surface)&&/^[a-f0-9]{64}$/.test(code)
 const msg=document.createElement('p')
 msg.textContent=valid?'ご案内を確認しています。':'ご案内のリンクをもう一度開いてください。'
 msg.setAttribute('role','status')
 document.body.replaceChildren(msg)
 if(valid)location.replace('https://casedesk.ara-tech.cc/access.html#'+surface+'/'+code)
})()
