import {workspaceAuth, readUrl, legacyUrl} from './integration.mjs';
import * as integration from './integration.mjs';
import {requiresReauthentication} from './auth-session.mjs';
import {privateText,privateMoney,privateFrame,releasePrivateFrame,setPrivateAmount,readPrivateAmount,releasePrivateAmount,resetPrivacy} from './pa-workspace-privacy.mjs';
import {createGallery,previewError} from './gallery.mjs';
import {createMailBodyView} from './mail-body-view.mjs';
import {createMailHtmlView} from './mail-html-view.mjs';
import {createCaseBasicsEditor} from './case-basics.mjs';
import {createCaseCalendar,caseColor,appointmentTime,compareAppointmentTimes,jstDate} from './case-calendar.mjs';
import {caseListGroups,groupDisplay} from './case-list-groups.mjs';
import {createScheduleLinkEditor} from './schedule-link-editor.mjs';
import {createManualIntake} from './manual-intake.mjs';
import {createCaseNameView} from './case-name-view.mjs';
import {createMailAttachmentCarousel} from './mail-carousel.mjs';
import {createThreadLink} from './manual-thread-link.mjs';
import {createReplyState,createAttemptStore} from './reply-state.mjs';
import {readSentHistory,sentNotice} from './send-completion.mjs';
import {clockField,dateWithWeekday,mountDateTime,validateClock} from './date-time-input.mjs';
import {createReplyComposer} from './reply-composer.mjs';
import {createIntakeComposer,followUpType} from './intake-composer.mjs';
import {createMailDraftStore} from './mail-drafts.mjs';
import {PAYMENT_METHOD_LABELS} from '../../js/pa-payment-display.mjs';
import {confirmationDisplayState} from '../../js/pa-confirmation-display.mjs';
const intakeCompletions = new Map();
const commercialCompletions = new Map();
import {createCaseMailSync} from './case-mail-sync.mjs';
import {savedExcerpt,mailAttachments,messageAttention} from './mail-model.mjs';
import {auditLabel,conversationRole,conversationTimeline,customerInbound,deliveryDate,deliveryLabel,deliveryOutcome,internalNotification,timelineDate} from './conversation-timeline.mjs';
import {escape,STATUS,STEPS,statusText,statusColor,displayStatus,paymentClosureBasis,eventDate,sortCases,filterCases,attention,paymentAttention,closedFollowup,reviewCounts,scheduleState,scheduleResponseLabel,flattenMaterials,commercialMaterials,inquiryFormSections,isClosedCase} from './model.mjs';

const $=id=>document.getElementById(id),central=$('detail-card');
const CASE_TABS=new Set(['overview','conversation','schedule','estimate','formal','invoice','documents','history']);
const tx=value=>escape(privateText(String(value??'未提供')));
const addresses=v=>Array.isArray(v)?v.join(', '):String(v||'未取得');
const date=value=>{if(!value||!Number.isFinite(Date.parse(value)))return '未提供';return timelineDate(value);};
const shortDate=value=>{if(!value||!Number.isFinite(Date.parse(value)))return '未定';return new Date(value).toLocaleDateString('ja-JP',{month:'2-digit',day:'2-digit'});};
const flag=(type,text)=>`<span class="pill ${escape(type)}">${tx(text)}</span>`;
const button=(text,act,style='',legacy=false)=>legacy&&passiveMail?'':`<button class="action ${style}" ${legacy?'data-legacy title="既存の業務操作画面で確認"':'data-action="'+escape(act)+'"'}>${escape(text)}${legacy?' ↗':''}</button>`;
let session=null,authEpoch=0,cases=[],selected=null,tab='overview',selectionEpoch=0,listEpoch=0,detail={},gallery=null,features=[],listError=null,attentionError=null,listLoading=false;
let estimateOriginalGallery=null;
let appointments=[],appointmentError=null,appointmentEditor=null,pendingAppointmentDate=null,preferredAppointmentDate=null;
let appointmentBusy=false,appointmentLocked=false;
let lastAuthSignal=null,featureLoad='idle';
let caseReadConflict=null;
const requests=new Set(),commercialListRequests=new Set(),listSyncRequests=new Set(),mailSyncRequests=new Set(),replyRequests=new Set();let threadLink=null,replyState=null,replyComposer=null,caseMailSync=null,caseLoad=null;
// Explicit passive mail viewing for audits: no mail POST or auto-import.
const passiveMail=new URL(location.href).searchParams.get('mail-view')==='readonly';
const orderPreviewEvidence=passiveMail&&new URL(location.href).searchParams.get('order-review')==='1';
class ReadFailure extends Error{constructor(code,status){super(code);this.code=code;this.status=status;}}
function failText(error){return error.status===403?'403 / 認証・ACL未解決':error.status===401?'認証・ACLまたは既存商務参照が未解決':error.code==='incomplete_result'?'一覧を完全に取得できませんでした':'読取に失敗しました';}
function errorBlock(error,label=''){
  return `<div class="read-error" role="status">${escape(label)} ${escape(failText(error))}<small>取得不能を「なし」「未入金」「確認済み」と扱いません。再取得は明示操作です。</small></div>`;
}
function abortRequests(pending=requests){for(const controller of pending)controller.abort();pending.clear();}
function showCaseConflictLatest(){
  if(!caseReadConflict)return;
  const box=document.createElement('dialog'),heading=document.createElement('h2'),body=document.createElement('div'),close=document.createElement('button');
  heading.textContent='保存済みの最新情報';
  const latest=caseReadConflict.latest;
  if(!latest)body.textContent='最新情報を取得できませんでした。';
  else for(const [label,key] of [['案件名','event_name'],['顧客','customer_name'],['団体','organization_name'],['メール','email'],['電話','phone'],['会場','venue'],['内部メモ','internal_memo'],['状態','status'],['更新日時','updated_at']]){
    const row=document.createElement('p');row.textContent=label+'：'+String(latest[key]??'未提供');body.append(row);
  }
  close.type='button';close.textContent='閉じる';close.addEventListener('click',()=>{box.close();box.remove();});
  box.addEventListener('close',()=>box.remove());
  box.append(heading,body);
  const basicsRebase=caseBasicsEditor.canRebase(),appointmentRebase=Boolean(appointmentEditor&&!appointmentBusy);
  if(latest&&canEditCaseBasics(latest)&&(basicsRebase||appointmentRebase)){
    const resume=document.createElement('button');resume.type='button';resume.dataset.caseConflictView='true';resume.textContent='最新版を確認して編集を続ける';
    resume.addEventListener('click',()=>{
      if(!caseReadConflict||basicsRebase&&!caseBasicsEditor.rebase(latest))return;
      const priorNotice=caseReadConflict.priorNotice;
      cases=cases.map(c=>c.id===latest.id?latest:c);caseReadConflict=null;
      document.querySelectorAll('[data-case-conflict]').forEach(node=>node.remove());
      $('manual-intake-status').textContent=(priorNotice?priorNotice+' ':'')+'最新版を確認しました。入力内容を照合してから保存してください。';
      renderList();box.close();box.remove();
    });box.append(resume);
  }
  box.append(close);document.body.append(box);box.showModal();
}
document.querySelector('.tabs').addEventListener('keydown', event => {
  const control=event.target.closest('[data-tab]');
  if(!control||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
  const tabs=[...event.currentTarget.querySelectorAll('[data-tab]:enabled')];
  const index=tabs.indexOf(control);
  if(index<0)return;
  const next=event.key==='ArrowRight'?(index+1)%tabs.length:
    event.key==='ArrowLeft'?(index+tabs.length-1)%tabs.length:
    event.key==='Home'?0:event.key==='End'?tabs.length-1:-1;
  if(next<0)return;
  event.preventDefault();
  tabs[next].focus();
});
document.addEventListener('click',event=>{
  if(!caseReadConflict)return;
  const button=event.target.closest('button');if(!button)return;
  if(button.id==='refresh-cases'||button.id==='sign-out'||button.matches('[data-case]')||button.dataset.caseConflictView==='true'||
     /^(閉じる|キャンセル|戻る)$/.test(button.textContent.trim()))return;
  event.preventDefault();event.stopImmediatePropagation();
},true);
document.addEventListener('submit',event=>{if(caseReadConflict){event.preventDefault();event.stopImmediatePropagation();}},true);
function acceptActiveSession(next,epoch){
  if(epoch!==authEpoch||!session)return false;
  if(!next?.access_token||next.user?.id!==session.user?.id){signOut(false);return false;}
  session=next;
  return true;
}
async function api(url,{blob=false,track=requests,timeout=25000}={}){
  if(!session)throw new ReadFailure('login_required',401);
  const epoch=authEpoch;
  if(session.expires_at&&session.expires_at*1000<=Date.now()){
    const fresh=await workspaceAuth.current().catch(()=>null);
    if(!acceptActiveSession(fresh,epoch))throw new ReadFailure('login_required',401);
  }
  const requestToken=session.access_token,controller=new AbortController();track.add(controller);
  let timer=setTimeout(()=>controller.abort(),timeout);
  try{
    const response=await fetch(readUrl(url),{method:'GET',cache:'no-store',headers:{authorization:'Bearer '+session.access_token},signal:controller.signal});
    if(!response.ok){let data;try{data=await response.json();}catch{}const code=data?.code||'read_unavailable';if(epoch===authEpoch&&session?.access_token===requestToken&&requiresReauthentication(code,response.status))signOut(false);throw new ReadFailure(code,response.status);}
    if(blob)return response.blob();
    const data=await response.json();if(data.ok!==true)throw new ReadFailure('invalid_read_response',503);return data.result;
  }catch(error){if(error.name==='AbortError')throw new ReadFailure('read_timeout_or_cancelled',503);throw error;}
  finally{clearTimeout(timer);track.delete(controller);}
}
function commercialRead(view,caseId,options){
  return api(view==='case'?'/data/desk-commercial-case/'+caseId:'/data/desk-commercial-summary',options);
}
function current(){return cases.find(c=>c.id===selected)||null;}
function getRows(surface){const state=detail[surface];return state?.state==='ready'?state.value:null;}
function readBlock(surface,label,render){
  const state=detail[surface];
  if(!state||state.state==='loading')return `<div class="load-state">${escape(label)}を取得中…</div>`;
  if(state.state==='error')return errorBlock(state.error,label);
  return render(state.value);
}
function rowsHtml(rows,{title,body,time,kind,formatTime=date}={}){
  if(!rows.length)return '<div class="empty-state">保存済み記録なし</div>';
  return '<div class="rows">'+rows.map(row=>`<article class="record"><div class="record-head"><strong>${tx(title?.(row)||'保存済み記録')}</strong><span class="record-date">${escape(formatTime(time?.(row)))}</span></div>${kind?'<div class="stage-info">'+tx(kind(row))+'</div>':''}${body?'<div class="record-body">'+tx(body(row))+'</div>':''}</article>`).join('')+'</div>';
}
function fact(label,value){return `<div class="fact"><span>${escape(label)}</span><b>${tx(value||'未提供')}</b></div>`;}
function pair(label,value){return `<div class="label-pair"><span>${escape(label)}</span><b>${tx(value||'未提供')}</b></div>`;}
const requestMailBody=(id,row)=>api(row.read_route==='live'?'/data/mail-live-body/'+id+'/'+encodeURIComponent(row.gmail_thread_id)+'/'+encodeURIComponent(row.gmail_message_id):'/data/mail-body/'+id+'/'+encodeURIComponent(row.gmail_message_id));
async function downloadMailOriginal(id,row,valid){
  const message=encodeURIComponent(row.gmail_message_id);
  const path=row.read_route==='live'?'/data/mail-live-original/'+id+'/'+encodeURIComponent(row.gmail_thread_id)+'/'+message:
    '/data/mail-original/'+id+'/'+message;
  const blob=await api(path,{blob:true});
  if(!valid())return;
  if(blob.type!=='application/octet-stream'||!blob.size)throw new ReadFailure('invalid_mail_original',503);
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download='gmail-original.eml';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),5000);
}
const bodyView=createMailBodyView({request:requestMailBody,downloadOriginal:downloadMailOriginal,isAuthenticated:()=>!!session});
const htmlView=createMailHtmlView();
const caseBasicsEditor=createCaseBasicsEditor();
const scheduleLinkEditor=createScheduleLinkEditor();
const manualIntake=createManualIntake();
function closeMobileCalendar(){if($('case-rail').classList.contains('mobile-open'))$('mobile-case-close').click();}
const caseCalendar=createCaseCalendar({displayText:privateText,
  onSelect:id=>{closeMobileCalendar();void selectCase(id);},
  onPick:day=>{preferredAppointmentDate=day;},
  onCreate:day=>{if(passiveMail||appointmentBusy||appointmentLocked)return;closeMobileCalendar();pendingAppointmentDate=day;if(current()){appointmentEditor={appointment_date:day};setTab('schedule');}else render();},
  onEdit:async(id,appointment)=>{
    if(appointmentBusy||appointmentLocked)return;
    closeMobileCalendar();
    const epoch=selectionEpoch+1;
    await selectCase(id);
    if(selected!==id||selectionEpoch!==epoch)return;
    setTab('schedule');
    if(appointment&&!passiveMail){
      const latest=appointments.find(row=>row.id===appointment.id&&row.inquiry_id===id);
      if(latest){appointmentEditor={...latest};render();}
    }else if(!appointment){detail.eventDateHelp=true;render();}
  }
});
const caseNames=createCaseNameView();
let mailGalleries=[];
function disposePreviews(){replyComposer?.detach();bodyView.detach();gallery?.dispose();gallery=null;estimateOriginalGallery?.dispose();estimateOriginalGallery=null;for(const g of mailGalleries)g.dispose();mailGalleries=[];}
function clearDetail(){bodyView.clear();detail.commercialPanel?.controller.abort();detail.scheduleMailController?.abort();detail.intakeComposer?.disposePreview();replyState?.setCase(null);htmlView.close();caseBasicsEditor.close();scheduleLinkEditor.close();closeInfo();disposePreviews();detail={};central.replaceChildren();$('inspector').replaceChildren();}
function renderCounts(){
  if(listLoading){$('global-unread').textContent='—';$('case-count').textContent='(—)';$('case-summary').textContent='読み込み中';return;}
  const counts=reviewCounts(cases);
  $('global-unread').textContent=cases.length&&cases.some(c=>c.attentionLoaded)?String(counts.needsReview):'—';
  $('global-unread').title='保存済み顧客返信の未確認案件数。Gmail未読メール件数ではありません。';
  const c=current(),att=c?attention(c):null;$('tab-unread').textContent=att?.needsReview===true?'NEW':'';
  $('case-count').textContent=cases.length?'('+cases.length+')':'(—)';
  $('case-summary').textContent=listError?'一覧取得失敗':cases.length?`未確認案件 ${counts.needsReview}件${counts.unknown?' / 未取得・未登録 '+counts.unknown+'件':''}`:'案件未取得';
}
function options(select,values,label){
  const previous=select.value;select.replaceChildren(new Option(label,''));
  for(const [value,name]of values)select.append(new Option(name,value));select.value=previous;
}
function updateFilters(){
  options($('type-filter'),[...new Set(cases.map(c=>c.case_type).filter(Boolean))].sort().map(t=>[t,t==='PA_EVENT'?'PAイベント':t]),'すべての種別');
  options($('status-filter'),[...new Set(cases.map(displayStatus).filter(Boolean))].map(s=>[s,STATUS[s]||s]),'すべての状態');
  options($('year-filter'),[...new Set(cases.map(eventDate).filter(Boolean).map(x=>x.slice(0,4)))].sort().map(y=>[y,y+'年']),'すべての年');
  options($('step-filter'),STEPS.map((name,i)=>[String(i+1),(i+1)+' '+name]),'すべての工程');
}
function visibleCases(){return sortCases(filterCases(cases,{term:$('search').value,review:$('filter').value,type:$('type-filter').value,status:$('status-filter').value,year:$('year-filter').value,step:$('step-filter').value}),$('order').value);}
function renderList(){
  if(listLoading){caseCalendar.close();renderCounts();document.querySelector('.asidebottom').textContent='読み込み中';$('case-list').innerHTML='<div class="load-state" role="status">案件一覧を取得中…</div>';return;}
  const list=visibleCases(),today=jstDate(),listAppointments=$('filter').value==='active'?appointments.filter(row=>!row.appointment_date||row.appointment_date>=today):appointments;
  if(session&&!listError)caseCalendar.open(list,listAppointments);
  else caseCalendar.close();
  $('new-case').disabled=passiveMail||!session;
  renderCounts();updateFilterSummary();if(listError){document.querySelector('.asidebottom').textContent='一覧取得失敗';$('case-list').innerHTML=errorBlock(listError,'案件一覧');return;}
  let month='',html=appointmentError?'<div class="read-error" role="status">関連予定を取得できませんでした。案件一覧は不完全です。更新して再確認してください。</div>':'';
  const rows=caseListGroups(list,listAppointments);
  const byDate=$('order').value==='event';
  let precedingDate;
  if($('order').value==='received') rows.sort((a,b)=>list.indexOf(a.case)-list.indexOf(b.case)||(a.date||'9999').localeCompare(b.date||'9999'));
  for(const row of rows){
    const c=row.case,d=row.date,group=$('order').value==='event'?(d?d.slice(0,7):'開催日未定'):'';
    if(group&&group!==month){month=group;html+=`<div class="month">${escape(group.replace('-','年 '))}${d?'月':''}</div>`;}
    if(byDate&&d&&d!==precedingDate){
      const [year,monthNumber,day]=d.split('-');
      html+=`<h3 class="pro-date-group">${escape(year)}年${Number(monthNumber)}月${Number(day)}日</h3>`;
    }
    precedingDate=d;
    const a=attention(c),payment=paymentAttention(c);
    const {title,time,summary}=groupDisplay(row);
    html+=`<button class="case ${c.id===selected?'selected':''}" style="border-left:4px solid ${caseColor(c.id)}" data-case="${escape(c.id)}" aria-pressed="${c.id===selected}"><span class="caldate">${escape(shortDate(d))}<small>${escape(d?d.slice(0,4):'')}</small></span><span style="min-width:0"><span class="casename" title="${escape(privateText(title))}"><span class="case-name-track"><span>${tx(title)}</span><span aria-hidden="true" hidden>${tx(title)}</span></span></span><span class="caseline" style="display:block">${tx(c.organization_name||c.customer_name||c.contact_name||'顧客未設定')}　${tx(time)}</span>${summary?`<span class="caseline" style="display:block">${tx(summary)}</span>`:''}${a.label!==statusText(c)?'<span class="casefoot">'+(a.needsReview===true?'<span class="newdot" aria-label="顧客返信未確認"></span>':'')+'<span>'+escape(a.label)+'</span></span>':''}</span><span class="rightbadges"><span class="tiny ${statusColor(c)==='green'?'success':statusColor(c)==='amber'?'warning':'neutral'}">${escape(statusText(c))}</span>${a.needsReview===true?'<span class="tiny new">返信未確認</span>':''}${payment.label?'<span class="tiny warning">'+escape(payment.label)+'</span>':''}${closedFollowup(c)?'<span class="tiny warning">'+(c.closedFollowup.unverified?'返信の確認が必要':'顧客対応・要対応')+'</span>':''}</span></button>`;
  }
  $('case-list').innerHTML=html||'<div class="empty-state">該当する案件はありません</div>';
  caseNames.mount($('case-list'));
  const managedCases=cases.filter(c=>c.desk_schedule_only!==true);
  const closed=managedCases.filter(isClosedCase).length;
  document.querySelector('.asidebottom').innerHTML=`<span>表示 ${list.length} / ${cases.length}件</span><span>進行 ${managedCases.length-closed} / 完了等 ${closed}</span>`;
}
function renderHeader(){
  const c=current();$('case-ref').textContent=c?'受付 '+(c.inquiry_number||'番号未提供'):'CASE —';
  const headerDate=$('header-date'), rawDate=c?String(eventDate(c)||''):'';
  const dateParts=rawDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  headerDate.hidden=!c;
  headerDate.style.setProperty('--pro-date-marker',c?caseColor(c.id):'transparent');
  headerDate.setAttribute('aria-label','開催日 '+(rawDate||'未定'));
  headerDate.innerHTML=dateParts?`<span>${Number(dateParts[2])} / ${escape(dateParts[1])}</span><strong>${Number(dateParts[3])}</strong>`:`<span>開催日</span><strong>${tx(rawDate||'未定')}</strong>`;
  $('title').textContent=privateText(c?.event_name||'案件を選択');
  $('head-state').textContent=c?statusText(c):'未選択';$('head-state').className='pill '+(c?statusColor(c):'blue');
  $('head-meta').innerHTML=c?`<span>開催 <b>${tx(dateWithWeekday(eventDate(c))||'未定')}</b></span><span>会場 <b>${tx(c.venue||'未設定')}</b></span>`:'';
  $('open-schedule').disabled=!c;
  const portal=$('open-portal');
  portal.hidden=passiveMail;
  if(c&&!passiveMail){portal.href='/pa/cases/'+encodeURIComponent(c.id)+'/portal';portal.removeAttribute('aria-disabled');portal.title='既存の案件別管理者ポータルを新しいタブで開く';}
  else{portal.removeAttribute('href');portal.setAttribute('aria-disabled','true');}
  document.querySelectorAll('[data-tab]').forEach(b=>{b.classList.toggle('active',b.dataset.tab===tab);b.disabled=!c;b.setAttribute('aria-pressed',String(b.dataset.tab===tab));});
  const activeTab=document.querySelector('[data-tab].active'),tabRail=activeTab?.parentElement;
  if(activeTab&&tabRail){const item=activeTab.getBoundingClientRect(),rail=tabRail.getBoundingClientRect();if(item.left<rail.left)tabRail.scrollLeft+=item.left-rail.left;else if(item.right>rail.right)tabRail.scrollLeft+=item.right-rail.right;}
  document.querySelectorAll('[data-top]').forEach(b=>b.classList.toggle('active',b.dataset.top==='cases'));
  renderCounts();
}
const unconfirmedOfferLabel='発行記録あり・同意未確認';
const estimateVersion=version=>version?'第'+version+'版':'保存済み見積なし';
function billingBalanceLabel(summary){
  if(!summary)return '未取得';
  if(!summary.billing_id)return '保存済み請求なし';
  if(summary.balance_minor===null)return '残額未取得';
  const balance=Number(summary.balance_minor);
  return balance>0?'残額あり':balance<0?'過払あり':'残額なし';
}
function formalOrderReadback(c,summary){
  const readbackSuffix=()=>!summary||!summary.confirmation_readback?' / 正式受注の状態未取得':
    summary.confirmation_readback!=='complete'?' / '+confirmationDisplayState({readback:summary.confirmation_readback}).label:'';
  if(summary?.accepted_contract_id)return '顧客同意済み / 見積 '+estimateVersion(summary.accepted_estimate_version)+readbackSuffix();
  if(!summary?.active_offer_id&&c?.progress?.estimate_approved_on&&c.progress.booking_confirmed_on){
    const legacy='旧工程に見積承認・予約確定あり';
    return legacy+readbackSuffix();
  }
  if(!summary)return '未取得';
  return confirmationDisplayState({
    active:summary.active_offer_id?{expires_at:summary.active_offer_expires_at}:null,
    delivery:{state:summary.confirmation_delivery_state},
    readback:summary.confirmation_readback
  }).label;
}
function hasUnresolvedDelivery(c){
  return detail.deliveries?.state==='ready'&&getRows('deliveries').some(row=>row.inquiry_id===c?.id&&deliveryOutcome(row)==='配送結果未確定');
}
function deliveryWarning(c){
  return hasUnresolvedDelivery(c)?'<div class="notice" role="status">配送結果が未確定の記録があります。再送前に履歴を確認してください。</div>':'';
}
function renderInspector(){
  const c=current();if(!c){$('inspector').replaceChildren();return;}
  const summary=c.commercialSummary;
  const unresolved=hasUnresolvedDelivery(c);
  $('inspector').innerHTML=`<section class="sidesection"><h3 class="sidehead">業務の進行状態</h3>${pair('現行見積',summary?estimateVersion(summary.current_estimate_version):'未取得')}${pair('正式受注',formalOrderReadback(c,summary))}${pair('請求残額',billingBalanceLabel(summary))}${pair('入金',detail.payments?.state==='ready'?getRows('payments').length+'記録':'未取得')}</section><section class="sidesection"><h3 class="sidehead">保存済み新着状態</h3>${pair('顧客返信',attention(c).label)}<p class="hint">メール未読件数は提供されていません。選択・閲覧では確認状態を変更しません。</p></section>${unresolved?'<div class="notice">配送結果UNKNOWNは安全停止。結果確認と業務操作は既存画面で確認してください。</div>':''}`;
}
function canEditCaseBasics(c){
  return Boolean(c&&!passiveMail&&session?.user?.id&&!isClosedCase(c)&&!c.deleted_at&&
    c.status!=='on_hold'&&!c.progress?.is_on_hold&&Number.isSafeInteger(c.revision)&&c.revision>0);
}
function openCaseBasics(editMemo=false){
  const inquiry=current(),ownerId=session?.user?.id,epoch=selectionEpoch;
  if(tab!=='overview'||!canEditCaseBasics(inquiry))return;
  const stillCurrent=()=>epoch===selectionEpoch&&selected===inquiry.id&&tab==='overview'&&session?.user?.id===ownerId;
  caseBasicsEditor.open({
    inquiry,stillCurrent,editMemo,
    save:async input=>{
      const {updateCaseBasics}=await import('./integration.mjs');
      return updateCaseBasics({...input,ownerId,stillCurrent});
    },
    readback:async(result,changes)=>{
      const snapshot=await api('/data/cases');
      if(!stillCurrent())return;
      const row=snapshot.cases.find(item=>item.id===inquiry.id);
      if(!Number.isSafeInteger(row?.revision)||row.revision<result.revision||
        Object.entries(changes).some(([key,value])=>row[key]!==value)){
        throw Error('case_basics_readback_unknown');
      }
      cases=cases.map(item=>item.id===inquiry.id?{...item,...row,
        progress:snapshot.progress.find(progress=>progress.inquiry_id===inquiry.id)||null}:item);
      detail[editMemo?'caseMemoSaved':'caseBasicsSaved']=true;
      void loadSurface('audit','/data/case/'+inquiry.id+'/audit',epoch);
      renderList();
      render();
    }
  });
}
function originalInquiryFields(inquiry){
  const fields=new Map(inquiryFormSections(inquiry.first_form_data).flatMap(group=>group.fields).map(field=>[field.key,field]));
  const groups=[
    ['開催内容・会場',['event_name','event_date','event_time','event_status','venue_name','venue_address','venue_type','expected_attendance']],
    ['ご依頼・ご相談',['requested_services','event_overview','estimate_notes','questions'],true],
    ['主催者',['organizer_type','organizer_name','organizer_representative','organizer_email','organizer_phone']],
    ['依頼者',['requester_name','requester_organization','requester_relation','requester_authority']],
    ['連絡窓口',['contact_source','contact_name','contact_email','contact_phone','preferred_contact_method']],
    ['支払担当・請求名義',['payer_source','payer_name','payer_organization','payer_email','payer_phone','invoice_name']],
    ['受付窓口・同意',['form_source','form_service','confirmation_consent']]
  ].map(([title,keys,longText])=>({title,longText,fields:keys.map(key=>fields.get(key))}));
  return '<div class="inquiry-original">'+groups.map(({title,fields,longText})=>
    '<section class="inquiry-original-section'+(longText?' inquiry-original-long':'')+'"><h3>'+escape(title)+'</h3><dl>'+
    fields.map(({key,label,value})=>'<div><dt>'+escape(label)+'</dt><dd data-intake-field="'+escape(key)+'">'+tx(value)+'</dd></div>').join('')+
    '</dl></section>').join('')+'</div>';
}

function overview(c){
  const p=c.progress||{},a=attention(c);
  const next=p.next_action||p.next_action_memo||c.next_action||p.memo||'保存済みの進行状況を確認';
  const step=Number(p.current_step);
  const fields=inquiryFormSections(c.first_form_data).flatMap(group=>group.fields);
  const originalValue=key=>fields.find(field=>field.key===key)?.value;
  const upcoming=appointments.filter(row=>row.inquiry_id===c.id && row.appointment_date>=jstDate())
    .sort((left,right)=>left.appointment_date.localeCompare(right.appointment_date)||compareAppointmentTimes(left,right));
  const plans=upcoming.map(row=>`<button class="overview-plan" data-action="schedule">
    <span>${escape(dateWithWeekday(row.appointment_date))}</span>
    <span><b>${tx(row.title)}</b><small>${escape(appointmentTime(row))}　${tx(row.location||'')}</small></span>
  </button>`).join('');
  return `<div class="pro-overview">
    <section>
      <h2 class="sectiontitle">最初のご依頼</h2>
      <p class="case-request-summary">${tx(c.first_form_data?originalValue('event_overview'):c.request_summary||'依頼概要未提供')}</p>
      ${c.first_form_data?`<p class="case-request-summary"><small>見積に関する希望</small><br>${tx(originalValue('estimate_notes'))}</p>`:''}
      <details class="group" data-original-inquiry>
        <summary>受付原本　${fields.length}項目</summary>
        ${c.first_form_data?'':'<p class="hint">フォーム原本は未取得です。</p>'}
        ${originalInquiryFields(c)}
      </details>
      <div class="group"><h2 class="sectiontitle">案件の基本情報</h2>${canEditCaseBasics(c)?button('基本情報を編集','case-basics','quiet'):''}${detail.caseBasicsSaved?'<p class="notice" role="status">基本情報を保存しました。</p>':''}<div class="facts">${fact('本番時間',p.confirmed_event_time||c.event_time)}${fact('顧客',c.organization_name||c.customer_name||c.contact_name)}${c.organization_name?fact('お客様・担当者',c.customer_name||c.contact_name):''}${fact('案件種別',c.case_type==='PA_EVENT'?'PAイベント':c.case_type)}${fact('担当',p.assigned_to||p.owner_name||c.assigned_to)}${fact('連絡先',c.email)}${fact('電話',c.phone)}</div><details><summary>進行状況の詳細</summary><div class="workflow">${STEPS.map((s,i)=>`<span class="${step===i+1?'current':step>i+1?'done':''}">${i+1} ${escape(s)}</span>`).join('')}</div><div class="stage-info">工程 ${Number.isInteger(step)&&step>0&&step<=14?step+' / 14':'未取得'}${p.is_on_hold?' / 保留':''}</div></details></div>
    </section>
    <aside class="pro-overview-context">
      <div id="overview-next-action" class="brief ${a.needsReview===true?'warn':''}">
        <div><span class="kicker">次の対応</span><strong>${tx(next)}</strong><small>${escape(a.label)}</small></div>
        ${button('やり取りを確認','conversation','blue')}
      </div>
      <section class="group">
        <h3 class="sectiontitle">関連予定 ${button('日程へ','schedule','quiet')}</h3>
        ${plans||'<p class="hint">今後の予定はありません</p>'}
      </section>
      <div class="group"><h2 class="sectiontitle">内部メモ</h2>${canEditCaseBasics(c)?button('内部メモを編集','case-memo','quiet'):''}${detail.caseMemoSaved?'<p class="notice" role="status">内部メモを保存しました。</p>':''}<p class="case-request-summary">${tx(c.internal_memo||'保存済みのメモなし')}</p></div><div class="group"><h2 class="sectiontitle">最近の動き <button class="lightbtn" data-action="history">履歴を表示 ›</button></h2>${readBlock('audit','監査履歴',()=>rowsHtml(businessEvents().slice(0,4),{title:r=>r.title,time:r=>r.at}))}</div>${attentionError?errorBlock(attentionError,'新着状態'):''}</aside></div>`;
}
function syncStatusHtml(){
  if(passiveMail)return '<strong data-mail-sync-state="readonly">メール閲覧モード：保存済み履歴とGmailの候補・原本を確認できます。</strong>';
  const state=caseMailSync.get(selected),labels={idle:'保存済みメールを確認中',syncing:'関連メールを同期中…',success:'関連メールを同期済み',unlinked:'関連付け済みの会話がありません',error:'メールを同期できません。保存済みの履歴を表示しています。'};
  const pending=detail.intakeThreadLink==='pending', disabled=state.promise||replyState?.pending(selected)||pending;
  const followUp=unlinkedIntakeFollowUp();
  const action=followUp?`<button type="button" class="action quiet" data-action="link-intake-follow-up" ${disabled?'disabled':''}>${pending?'初回返信を照合中…':'初回返信のスレッドを紐付けて同期'}</button>`:'';
  const error=detail.intakeThreadLink==='error'?'<p>初回返信の紐付けを確認できませんでした。再確認するか「顧客メールを関連付け」から確認してください。</p>':'';
  return `<span class="hint" data-mail-sync-state="${escape(state.phase)}">${escape(labels[state.phase])}</span><div class="inlinebtns"><button type="button" class="action quiet" data-action="mail-sync" ${disabled?'disabled':''}>この案件のメールを再取得</button>${action}</div>${error}${state.lastSuccess?`<small class="hint">最終同期 <time data-mail-sync-success>${escape(date(state.lastSuccess))}</time></small>`:''}`;
}
function unlinkedIntakeFollowUp(){
  const links=getRows('links'), deliveries=getRows('deliveries');
  if(current()?.submission_source!=='public_form'||!Array.isArray(links)||!Array.isArray(deliveries))return null;
  const sent=deliveries.filter(row=>row.inquiry_id===selected&&row.message_type===followUpType&&row.status==='sent');
  if(sent.length!==1||!sent[0].gmail_message_id||!sent[0].gmail_thread_id||links.some(link=>
    link.conversation_role==='primary_conversation'||link.gmail_thread_id===sent[0].gmail_thread_id))return null;
  return sent[0];
}
function renderMailSyncStatus(){const host=$('case-mail-sync');if(host&&current()&&caseMailSync)host.innerHTML=syncStatusHtml();}
async function linkIntakeFollowUp(followUp){
  const id=selected, epoch=selectionEpoch;
  if(caseMailSync.get(id).promise)return;
  const sameCase=()=>id===selected&&epoch===selectionEpoch;
  detail.intakeThreadLink='pending';renderMailSyncStatus();
  try{
    const {result}=await authenticatedMailRequest({
      action:'link_intake_follow_up',inquiry_id:id,delivery_id:followUp.id
    },()=>sameCase()&&tab==='conversation');
    if(!sameCase())return;
    if(result?.inquiry_id!==id||result.gmail_thread_id!==followUp.gmail_thread_id)throw Error('mail_link_conflict');
    await loadSurface('links','/data/case/'+id+'/links',epoch);
    if(!sameCase())return;
    if(!getRows('links')?.some(link=>link.inquiry_id===id&&link.gmail_thread_id===result.gmail_thread_id)){
      throw Error('mail_link_readback_unverified');
    }
    delete detail.intakeThreadLink;renderMailSyncStatus();
  }catch{
    if(sameCase()){detail.intakeThreadLink='error';renderMailSyncStatus();}
  }
}
async function syncSelectedMail({retryIntake=false}={}){
  const id=selected,epoch=selectionEpoch;
  const canSync=()=>id===selected&&epoch===selectionEpoch&&tab==='conversation'&&session&&
    !replyState.pending(id)&&detail.intakeThreadLink!=='pending';
  if(passiveMail||!id||!canSync()||current()?.recontact_closed_at)return;
  if(caseLoad?.id===id&&caseLoad.epoch===epoch)await caseLoad.promise;
  if(!canSync())return;
  const followUp=unlinkedIntakeFollowUp();
  if(followUp&&(retryIntake||!detail.intakeThreadLink))await linkIntakeFollowUp(followUp);
  if(canSync())return caseMailSync.run(id);
}
function persistCaseView(){
  const url=new URL(location.href);
  url.searchParams.set('case',selected);
  if(tab==='overview')url.searchParams.delete('tab');
  else url.searchParams.set('tab',tab);
  window.history.replaceState({...window.history.state,caseDeskRestoredSelection:true},'',url);
}
function conversation(c){
  const live=detail.liveMail,candidates=detail.mailCandidates;
  const labels={no_thread_links:'承認済みスレッドなし / 未紐付けメールは未確認',partial_unknown:'Gmail取得・帰属照合が一部失敗 / 最新は未確認',index_gap:'索引未更新あり / 承認済みスレッドから表示',linked_threads_current:'承認済みスレッドの索引に欠落なし'};
  const status=live?.state==='ready'?labels[live.value.status]||'Gmailの確認結果は不明':live?.state==='loading'?'Gmailを確認中…':live?.state==='error'?'Gmail取得失敗 / 最新は未確認':'保存済みメールを表示しています。';
  const linkLabel=passiveMail?'顧客メール候補を確認':'顧客メールを関連付け';
  const syncHint=passiveMail?'検索・原本確認は読み取り専用です。':'やり取りを開くと、この案件に関連付け済みのスレッドを取り込みます。同期ではGmailを既読・確認済みにはしません。';
  const markAvailable=!passiveMail&&attention(c).needsReview===true&&Number.isFinite(Date.parse(c.attention?.last_seen_inbound_at||''));
  return `<div class="pro-panel-heading"><h2 class="sectiontitle">やり取り <small>閲覧で既読にしません</small></h2><div class="toolbar">${flag(attention(c).needsReview===true?'red':'blue',attention(c).label)}${markAvailable?`<button class="action quiet" data-action="mark-read" ${detail.markHandled==='pending'?'disabled':''}>${detail.markHandled==='pending'?'保存中…':'確認済みにする'}</button>`:''}${closedFollowup(c)&&!passiveMail?`<button class="action quiet" data-action="resolve-closed-reply" ${detail.closedFollowup==='pending'||c.closedFollowup.dispatch_locked?'disabled':''}>${c.closedFollowup.dispatch_locked?'送信結果を確認してください':detail.closedFollowup==='pending'?'保存中…':'顧客対応を完了・不要にする'}</button>`:''}${detail.closedFollowup==='error'?'<span data-closed-followup-error role="status">顧客対応を更新できませんでした。再取得して確認してください。</span>':''}${detail.markHandled==='error'?'<span role="status">確認状態を保存できませんでした。再取得して確認してください。</span>':''}</div></div>
    <div class="mail-tools"><div role="status" id="case-mail-sync">${syncStatusHtml()}</div>
    <div class="inlinebtns"><button class="action quiet" data-action="mail-link">${linkLabel}</button>
      <button class="action quiet" data-action="mail-live" ${live?.state==='loading'?'disabled':''}>取込せず原本を確認</button></div></div>
    <details id="mail-read-diagnostics" class="hint"${live?' open':''}>
      <summary>Gmailの原本確認と取込状況</summary>
      <p role="status">${escape(status)}</p><p>${syncHint}</p>
      ${live?.state==='ready'?'<small>確認 '+escape(date(live.value.checked_at))+' / DB保存なし</small>':''}
      ${live?.state==='error'?errorBlock(live.error,'Gmail'):''}
      ${candidates?.state==='ready'?'<p>顧客メール候補 '+(candidates.value.candidates||[]).length+'スレッド / 同じ顧客アドレスの案件 '+candidates.value.matching_case_count+'件</p>':
        candidates?.state==='error'?errorBlock(candidates.error,'顧客メール候補'):''}
    </details><div id="intake-composer-host"></div><div id="reply-composer-host"></div>${renderConversationTimeline(c)}`;
}

function conversationEntries(inquiry) {
  const indexed=getRows('messages')||[];
  const verified=Object.values(detail.sentCommercial||{});
  return conversationTimeline(inquiry, [...indexed,...verified], getRows('deliveries') || []);
}

function openHistoryMailHtml(button) {
  const inquiry=current(),epoch=selectionEpoch,owner=session?.user?.id;
  if(!inquiry||tab!=='conversation'||!owner)return;
  const card=button.closest('article');
  const entry=conversationEntries(inquiry).find(row=>row.kind!=='form'&&(row.message
    ? row.message.gmail_message_id===card?.dataset.message
    : row.deliveries[0]?.id===card?.dataset.deliveryId));
  if(!entry||customerInbound(entry))return;
  const message=entry.message;
  const delivery=entry.deliveries.find(deliveredHtml);
  if(!message&&!delivery)return;
  return htmlView.open({
    downloadOriginal:message?valid=>downloadMailOriginal(inquiry.id,message,valid):null,
    isCurrent:()=>epoch===selectionEpoch&&selected===inquiry.id&&tab==='conversation'&&session?.user?.id===owner,
    request:async()=>{
      if(message){
        const original=await requestMailBody(inquiry.id,message);
        if(original.gmail_message_id!==message.gmail_message_id||(original.inquiry_id&&original.inquiry_id!==inquiry.id)){
          throw Error('mail_binding_mismatch');
        }
        if(original.body_html||original.body_html_truncated||!delivery)return original;
      }
      const result=await api('/data/mail-delivery-html/'+inquiry.id+'/'+encodeURIComponent(delivery.id));
      if(result.inquiry_id!==inquiry.id||result.delivery_id!==delivery.id||result.source!=='delivery_template'){
        throw Error('mail_binding_mismatch');
      }
      return result;
    }
  });
}

function replyableMessages() {
  const inquiry=current();
  if (!inquiry || passiveMail || inquiry.deleted_at || detail.deliveries?.state !== 'ready') return [];
  if(isClosedCase(inquiry)&&(inquiry.case_type!=='PA_EVENT'||!closedFollowup(inquiry)||inquiry.closedFollowup?.dispatch_locked))return [];
  return conversationEntries(current()).filter(customerInbound)
    .map(entry => entry.message).filter(row => row.index_state !== 'not_indexed'&&(!isClosedCase(inquiry)||row.gmail_message_id===inquiry.closedFollowup?.reply_source_id));
}

function deliveryAttempts(deliveries) {
  if (!deliveries.length) return '';
  return `<details class="timeline-attempts"><summary>配送記録 ${deliveries.length}件</summary>
    ${deliveries.map(row => `<p>${escape(deliveryLabel(row))}・${escape(deliveryOutcome(row))}
      / ${escape(timelineDate(deliveryDate(row)))} / 試行 ${escape(row.attempt_number ?? '未取得')}
      ${row.error_summary ? ' / ' + escape(row.error_summary) : ''}
      ${row.gmail_message_id ? '<br>Gmail ID ' + escape(row.gmail_message_id) : ''}
    </p>`).join('')}</details>`;
}

function canStartFollowUp(inquiry) {
  return Boolean(!passiveMail && inquiry?.submission_source==='public_form' &&
    inquiry.email?.trim() && !isClosedCase(inquiry) &&
    ['new','new_inquiry','follow_up_pending'].includes(inquiry.status) &&
    detail.deliveries?.state==='ready' &&
    !detail.deliveries.value.some(row=>row.message_type===followUpType));
}

function formReplyOption(inquiry) {
  if(!session?.user?.id)return {reason:'返信には管理者の認証が必要です。'};
  if(isClosedCase(inquiry)||inquiry.deleted_at)return {reason:'終了済みの案件には返信できません。'};
  const recipient=inquiry.email?.trim();
  if(!recipient||!/^\S+@\S+\.\S+$/u.test(recipient))return {reason:'案件の顧客メールアドレスを確認してください。'};
  if(detail.deliveries?.state!=='ready')return {reason:'配送履歴を取得してから返信できます。'};
  try {
    if((!passiveMail&&(intakeAttempts.blocked(inquiry.id)||replyState.blocked()))||
       detail.deliveries.value.some(row=>row.message_type===followUpType&&deliveryOutcome(row)==='配送結果未確定')){
      return {reason:'送信結果を確認できない記録があります。配送履歴を確認してください。'};
    }
  } catch {return {reason:'二重送信防止の記録を確認できません。'};}
  const address=recipient.toLowerCase();
  const links=getRows('links')||[];
  const source=replyableMessages().find(row=>
    (row.reply_to||row.from_address)?.trim().toLowerCase()===address&&
    links.some(link=>link.inquiry_id===inquiry.id&&link.gmail_thread_id===row.gmail_thread_id));
  if(source)return {recipient,source};
  const firstReplies=detail.deliveries.value.filter(row=>row.message_type===followUpType&&row.status==='sent');
  const sent=firstReplies[0];
  if(firstReplies.length===1&&sent.inquiry_id===inquiry.id&&!sent.error_summary&&sent.id&&
    /^[A-Za-z0-9_-]{1,200}$/u.test(sent.gmail_message_id||'')&&/^[A-Za-z0-9_-]{1,200}$/u.test(sent.gmail_thread_id||'')&&
    sent.recipient?.trim().toLowerCase()===address){
    const source={inquiry_id:inquiry.id,direction:'outbound',subject:sent.subject,
      gmail_message_id:sent.gmail_message_id,gmail_thread_id:sent.gmail_thread_id};
    return {recipient,source,deliveryId:sent.id};
  }
  if(passiveMail)return {reason:'閲覧専用モードでは返信を編集・送信できません。'};
  if(canStartFollowUp(inquiry))return {first:true};
  return {reason:'この案件の返信元を確認できません。'};
}

function automaticReceipt(receipts) {
  if(!receipts.length)return '';
  const newest=receipts[0].deliveries.find(row=>row.message_type==='customer_receipt');
  return `<details id="inquiry-automatic-receipt"><summary>${tx('受付確認メール・'+deliveryOutcome(newest))}</summary>${
    receipts.map(entry=>entry.message?renderTimelineMail(entry,false):deliveryEntry(entry)).join('')
  }</details>`;
}
function formEntry(inquiry, entry, receipts) {
  const option=formReplyOption(inquiry);
  const form=inquiry.first_form_data||{};
  const excerpt=[form.event_overview,form.estimate_notes,form.questions].filter(Boolean).join('\n');
  const first=option.first&&!detail.intakeComposer;
  const reason=option.reason||(detail.intakeComposer?'このカードで編集中です。':'');
  const reply='<div class="inlinebtns"><button type="button" class="action blue" data-form-reply'+
    (first?' data-intake-reply':'')+(reason?' disabled aria-describedby="form-reply-reason"':'')+'>'+
    (first?'お客様に返信':'返信')+'</button></div>'+
    (reason?'<p class="hint" id="form-reply-reason">'+escape(reason)+'</p>':'<p class="hint" id="form-reply-editing" role="status" hidden></p>');
  return `<article class="mail-row no-attachments" data-timeline-kind="form" data-timeline-key="form"><div class="mail-text">
    <div class="mail-heading"><strong>お問い合わせ受付</strong><time>${escape(timelineDate(entry.at))}</time></div>
    <p class="mail-address">受付番号 ${escape(inquiry.inquiry_number || '未取得')} / 受付先 ARA-TECH</p>
    ${automaticReceipt(receipts)}<strong class="mail-subject">${escape('お問い合わせ：'+(form.event_name||inquiry.event_name||'案件名未取得'))}</strong><p class="mail-excerpt">${escape(excerpt||'受付原文は概要で確認できます。')}</p>${reply}${originalInquiryFields(inquiry)}</div></article>`;
}

function openIntakeComposer() {
  const inquiry = current();
  if (!canStartFollowUp(inquiry) || detail.intakeComposer) return;
  try {
    if (intakeAttempts.has(inquiry.id)) {
      openInfo('初回フォローメール','<p>送信は試行済みです。配送記録とGmail履歴を確認してください。</p>');
      return;
    }
  } catch {
    openInfo('初回フォローメール','<p>送信の試行記録を確認できません。配送記録を確認してください。</p>');
    return;
  }
  const caseDetail = detail;
  const owner = session?.user?.id;
  const draft=mailDrafts.forCase(owner,inquiry.id,'intake');
  const epoch = selectionEpoch;
  const isCurrent = () => epoch===selectionEpoch && selected===inquiry.id;
  const form = createIntakeComposer({inquiry, draft, requestPreview:({recipient,subject,body,attachments})=>
    authenticatedMailRequest({
      action:'preview_content_hearing', inquiry_id:inquiry.id, expected_recipient:recipient, subject, body, attachments
    }, ()=>isCurrent() && tab==='conversation', {endpoint:'/api/pa-mail'}), close:()=>{
    form.disposePreview();
    delete detail.intakeComposer;
    render();
    central.querySelector('[data-intake-reply]')?.focus();
  }, send:async ({recipient,subject,body,attachments,confirmationToken})=>{
    const key = inquiry.id;
    intakeAttempts.begin(key,inquiry.id);
    try {
      const result = await authenticatedMailRequest({
        action:'send_content_hearing_confirmed', inquiry_id:inquiry.id, expected_recipient:recipient, subject, body,
        attachments, confirmation_token:confirmationToken
      }, ()=>isCurrent() && tab==='conversation', {endpoint:'/api/pa-mail', track:replyRequests, timeout:65000});
      if (result.delivery?.message_type!==followUpType ||
          result.delivery.recipient?.trim()!==recipient || result.delivery.subject!==subject) {
        throw Error('follow_up_delivery_mismatch');
      }
      if (result.ok!==true || result.delivery.status!=='sent' || !result.delivery.id ||
          !result.delivery.gmail_message_id) throw Error('follow_up_delivery_unknown');
      intakeAttempts.finish(key,'sent');
      draft.clear();
      if (session?.user?.id!==owner) return result;
      intakeCompletions.set(key,{delivery:result.delivery,phase:'pending'});
      form.disposePreview();
      delete caseDetail.intakeComposer;
      if(isCurrent()&&result.delivery.body&&Array.isArray(result.delivery.attachments)){
        const rows=getRows('deliveries')||[];
        if(!rows.some(row=>row.id===result.delivery.id)){
          detail.deliveries={state:'ready',value:[...rows,{...result.delivery,inquiry_id:key,
            attachment_manifest:{files:result.delivery.attachments}}]};
        }
      }
      if (result.case_state?.result_status==='waiting_customer_reply') {
        cases = cases.map(row=>row.id===key ? {...row,status:'waiting_customer_reply'} : row);
        renderList();
      }
      if (selected===key) void refreshIntakeDelivery(key);
      return result;
    } catch (error) {
      if (error.beforeDispatch||['follow_up_recipient_changed','invalid_confirmation','content_hearing_prepare_failed','invalid_action','invalid_input'].includes(error.message)) intakeAttempts.release(key);
      else intakeAttempts.finish(key,'unknown');
      throw error;
    }
  }});
  detail.intakeComposer = form;
  render();
  form.scrollIntoView({block:'nearest'});
  form.elements.body.focus({preventScroll:true});
}

async function refreshIntakeDelivery(id) {
  const completion = intakeCompletions.get(id);
  if (!completion || selected!==id || completion.phase==='loading') return;
  const epoch = selectionEpoch;
  const {delivery} = completion;
  completion.phase = 'loading';
  render();
  try {
    if (caseLoad?.id===id) await caseLoad.promise;
    if (epoch!==selectionEpoch) return;
    const rows = await readSentHistory(async()=>{
      const saved=await api('/data/case/'+id+'/deliveries',{timeout:4500});
      if (!Array.isArray(saved) || !saved.some(row=>row.inquiry_id===id &&
        row.id===delivery.id && row.gmail_message_id===delivery.gmail_message_id &&
        row.message_type===followUpType && row.status==='sent' && row.body?.trim())) throw Error('delivery_readback_unverified');
      return saved;
    },{current:()=>epoch===selectionEpoch&&selected===id});
    detail.deliveries = {state:'ready',value:rows};
    const [links,messages] = await Promise.allSettled([api('/data/case/'+id+'/links'),api('/data/mail/'+id)]);
    if (epoch!==selectionEpoch) return;
    if(links.status==='fulfilled'&&Array.isArray(links.value)&&links.value.every(link=>link.inquiry_id===id)){
      detail.links={state:'ready',value:links.value};
    }
    if(messages.status==='fulfilled'&&Array.isArray(messages.value)&&messages.value.every(message=>message.inquiry_id===id)){
      applyIndexedMail(messages.value);
    }
    completion.phase = 'ready';expireSuccess(completion);
  } catch {
    // Keep the confirmed send separate from history availability.
  } finally {
    if (completion.phase==='loading') completion.phase = 'pending';
    if (epoch===selectionEpoch) {
      render();
      if (tab==='conversation') {
        const card = Array.from(central.querySelectorAll('[data-delivery-id],[data-message]')).find(row=>
          row.dataset.deliveryId===delivery.id || row.dataset.message===delivery.gmail_message_id);
        const notice = central.querySelector('[data-intake-notice]');
        const target = card?.previousElementSibling===notice ? notice : card || notice;
        target?.scrollIntoView({block:'start'});
      }
    }
  }
}

async function refreshCommercialDelivery(id){
  const completion=commercialCompletions.get(id);
  if(!completion||id!==selected||completion.phase==='loading')return;
  const epoch=selectionEpoch;
  const active=()=>epoch===selectionEpoch&&id===selected&&commercialCompletions.get(id)===completion;
  const {receipt}=completion;
  completion.phase='loading';
  render();
  try{
    const messages=await readSentHistory(async()=>{
      const rows=await api('/data/mail/'+id,{timeout:4500});
      if(!Array.isArray(rows))throw Error('delivery_readback_unverified');
      if(!rows.some(row=>row.inquiry_id===id&&row.direction==='outbound'&&
        row.gmail_message_id===receipt.messageId&&row.gmail_thread_id===receipt.threadId)){
        if(!receipt.jobId)throw Error('delivery_readback_unverified');
        await readCommercialMessage(id,receipt.jobId,receipt.messageId,receipt.threadId,active);
      }
      return rows;
    },{current:active});
    applyIndexedMail(messages);
    completion.phase='ready';expireSuccess(completion);
  }catch{
    completion.phase='pending';
  }finally{
    if(active())render();
  }
}

async function readCommercialMessage(id,jobId,messageId,threadId,active){
  const row=await api('/data/sent-commercial/'+id+'/'+jobId,{timeout:6500});
  if(!active()||row?.inquiry_id!==id||row.job_id!==jobId||row.gmail_message_id!==messageId||
    row.gmail_thread_id!==threadId||row.direction!=='outbound')throw Error('sent_readback_unavailable');
  (detail.sentCommercial??={})[messageId]=row;
  return row;
}

function savedCommercialDeliveries(data){
  const id=selected;
  const indexed=new Set((getRows('messages')||[]).map(row=>row.gmail_message_id));
  const absent=(data?.outbox||[]).filter(row=>row.inquiry_id===id&&row.state==='sent'&&row.reply_binding?.delivery_mode==='new_message'
    &&row.provider_message_id&&row.provider_thread_id&&!indexed.has(row.provider_message_id)&&!detail.sentCommercial?.[row.provider_message_id]);
  return absent;
}

async function showSavedSentCommercial(job){
  const epoch=selectionEpoch,id=selected;
  const active=()=>epoch===selectionEpoch&&selected===id;
  try{
    const row=await readCommercialMessage(id,job.id,job.provider_message_id,job.provider_thread_id,active);
    if(!active())return;
    if(tab==='conversation')render();
    openInfo('送信済みメール', `<div class="facts">${fact('宛先',row.to_addresses.join(', '))}
      ${fact('件名',row.subject)}${fact('送信時刻',timelineDate(row.sent_at))}</div>
      <pre class="record-body">${tx(row.body_text)}</pre><h3>送信時の添付</h3>
      <ul>${row.attachment_metadata.map((file,index)=>`<li>${tx(file.filename)} <button type="button" class="lightbtn" data-download-commercial="${index}">添付を保存</button></li>`).join('')}</ul>`);
    for(const button of $('modal-wrap').querySelectorAll('[data-download-commercial]'))button.onclick=async()=>{
      button.disabled=true;
      try{
        const index=button.dataset.downloadCommercial;
        const blob=await api('/data/sent-commercial/'+id+'/'+job.id+'/'+index,{blob:true});
        if(!active()||!button.isConnected)return;
        const url=URL.createObjectURL(blob), link=document.createElement('a');
        link.href=url;link.download=row.attachment_metadata[Number(index)].filename;link.click();
        setTimeout(()=>URL.revokeObjectURL(url),1000);
      }catch{if(active())button.textContent='添付を取得できません。再取得';}
      finally{button.disabled=false;}
    };
  }catch(error){if(active())openInfo('送信済みメール',errorBlock(error,'送信記録に対応する原本'));}
}

async function loadCommercialMailHistory(id,epoch){
  const active=()=>id===selected&&epoch===selectionEpoch&&tab==='conversation';
  try{
    if(caseLoad?.id===id)await caseLoad.messages;
    if(!active()||!supportsOrder(current()))return;
    const data=await loadDeskCommercial(id,epoch);
    const missing=savedCommercialDeliveries(data);
    if(!missing.length)return;
    for(const job of missing){
      if(!active())return;
      try{await readCommercialMessage(id,job.id,job.provider_message_id,job.provider_thread_id,active);}catch{}
    }
    if(active())render();
  }catch{}
}

function expireSuccess(entry){
  const id=selected;
  setTimeout(()=>{
    entry.dismissed=true;
    if(selected!==id)return;
    if(entry===commercialCompletions.get(id)||entry===intakeCompletions.get(id))
      central.querySelectorAll('[data-delivery="ready"]').forEach(node=>node.remove());
  },4000);
}
function commercialCompletionNotice(id){
  const completion=commercialCompletions.get(id);
  if(!completion)return '';
  if(completion.phase==='ready'&&completion.dismissed)return '';
  return '<div class="notice" data-delivery="'+completion.phase+'" role="status">'+sentNotice(completion.phase)+
    (completion.phase==='pending'?' <button type="button" class="lightbtn" data-commercial-recheck>履歴を再取得</button>':'')+'</div>';
}

function intakeCompletionNotice(id) {
  const completion = intakeCompletions.get(id);
  if (!completion) return '';
  if(completion.phase==='ready'&&completion.dismissed)return '';
  return '<div class="notice" role="status" data-delivery="' + completion.phase + '" data-intake-notice>'+sentNotice(completion.phase)+
    (completion.phase==='pending'?' <button type="button" class="lightbtn" data-intake-recheck>履歴を再取得</button>':'')+'</div>';
}

const deliveredHtml = row => row.status==='sent'&&deliveryOutcome(row)==='送信済み'&&row.body&&
  ['customer_receipt',followUpType].includes(row.message_type);
const historyHtmlButton = '<button type="button" class="lightbtn body-read" data-history-mail-html>HTML本文を表示</button>';

function mailCardText({entry,dir,label,badges='',from,to,cc,subject,attachments,body,controls=''}) {
  const address = '差出人 '+from+' / 宛先 '+to+(cc?' / CC '+cc:'');
  return '<div class="mail-heading"><span class="mail-direction '+dir+'">'+escape(label)+'</span>'+badges+
    '<time>'+escape(timelineDate(entry.at))+'</time><span class="mail-attachment-count">添付 '+attachments+'</span></div>'+
    '<div class="mail-address" title="'+escape(address)+'">差出人 '+escape(from)+'<br>宛先 '+escape(to)+(cc?'<br>CC '+escape(cc):'')+'</div>'+
    '<strong class="mail-subject">'+escape(subject)+'</strong><p class="mail-excerpt">'+body+'</p>'+
    '<button type="button" class="lightbtn body-read" data-body-read aria-expanded="false">全文を表示</button>'+controls;
}
const followUpBody = entry => entry.deliveries.find(row=>row.message_type===followUpType && row.status==='sent')?.body;

function intakeAttachmentSummary(row) {
  const files=row?.attachment_manifest?.files;
  if(row?.message_type!==followUpType||row.status!=='sent'||!Array.isArray(files))return null;
  const status={
    pending:'送信時に記録済み。Gmail原本を照合待ち',
    verified:'Gmail原本と照合済み',
    fetch_failed:'送信時に記録済み。Gmail原本の取得・照合に失敗'
  }[row.attachment_readback_state];
  const repair=row.attachment_readback_state!=='verified'&&!passiveMail
    ? '<button type="button" class="lightbtn" data-intake-repair="'+escape(row.id)+'" '+
      (detail.intakeAttachmentRepair==='pending'?'disabled':'')+'>Gmail原本を再確認</button>'
    : '';
  return {
    count:files.length?files.length+'件':'なし',
    content:'<p class="hint" data-intake-attachment-state>'+escape(status||'送信時の添付を記録済み')+'</p>'+
      (files.length?'<ul>'+files.map((file,index)=>'<li>'+escape(file.filename)+'（'+escape(file.size)+' bytes）'+
        (row.attachment_readback_state==='verified'&&row.attachment_matches?.[index]
          ? ' <button type="button" class="lightbtn" data-intake-download="'+escape(row.id)+'" data-attachment-position="'+index+
            '" aria-label="'+escape(file.filename)+'を保存">保存</button>':'')+'</li>').join('')+'</ul>':'')+
      repair+(repair&&detail.intakeAttachmentRepair==='error'?'<p class="hint" role="status">Gmail原本を確認できませんでした。</p>':'')
  };
}

function conversationAttachments(entry){
  const items=mailAttachments(entry.message);
  if(entry.message?.job_id&&!getRows('messages')?.some(row=>row.gmail_message_id===entry.message.gmail_message_id))
    return items.map(item=>({...item,commercialJob:entry.message.job_id,asset_id:item.asset_id||String(item.index)}));
  const delivery=entry.deliveries.find(row=>row.message_type===followUpType&&row.status==='sent'&&row.attachment_manifest);
  if(!delivery)return items;
  if(delivery.attachment_readback_state!=='verified'||!Array.isArray(delivery.attachment_matches))return [];
  return items.flatMap(item=>{
    const position=delivery.attachment_matches.indexOf(item.asset_id);
    if(position<0)return [];
    return [{...item,intakePreview:'/data/mail-intake-attachment/'+delivery.inquiry_id+'/'+
      encodeURIComponent(delivery.id)+'/'+position+'/preview'}];
  });
}

async function downloadIntakeAttachment(button){
  const id=selected,epoch=selectionEpoch,deliveryId=button.dataset.intakeDownload,position=button.dataset.attachmentPosition;
  const row=getRows('deliveries')?.find(item=>item.id===deliveryId&&item.inquiry_id===id&&item.attachment_readback_state==='verified');
  const file=row?.attachment_manifest?.files?.[Number(position)];
  if(!file)return;
  button.disabled=true;
  try{
    const blob=await api('/data/mail-intake-attachment/'+id+'/'+encodeURIComponent(deliveryId)+'/'+position,{blob:true});
    if(epoch!==selectionEpoch||selected!==id)return;
    const objectUrl=URL.createObjectURL(blob), link=document.createElement('a');
    link.href=objectUrl;link.download=file.filename;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
  }catch(error){
    if(epoch===selectionEpoch&&selected===id)openInfo('添付原本',errorBlock(error,'添付原本'));
  }finally{
    button.disabled=false;
  }
}

async function repairIntakeHistory(deliveryId){
  const id=selected,epoch=selectionEpoch;
  const row=getRows('deliveries')?.find(item=>item.id===deliveryId&&item.inquiry_id===id&&item.message_type===followUpType&&item.status==='sent');
  if(passiveMail||!row||detail.intakeAttachmentRepair==='pending')return;
  const sameCase=()=>id===selected&&epoch===selectionEpoch;
  detail.intakeAttachmentRepair='pending';render();
  try{
    const {result}=await authenticatedMailRequest({action:'reconcile_content_hearing',inquiry_id:id,delivery_id:row.id},
      sameCase,{endpoint:'/api/pa-mail',track:replyRequests,timeout:65000});
    if(!sameCase())return;
    if(result?.link?.inquiry_id!==id||result.link.gmail_thread_id!==row.gmail_thread_id)throw Error('mail_link_conflict');
    if(result.caseState?.result_status==='waiting_customer_reply'){
      cases=cases.map(item=>item.id===id?{...item,status:'waiting_customer_reply'}:item);
      renderList();
    }
    const loads=[['deliveries','/data/case/'+id+'/deliveries'],['links','/data/case/'+id+'/links'],['messages','/data/mail/'+id]];
    await Promise.all(loads.map(([name,url])=>loadSurface(name,url,epoch)));
    if(sameCase())delete detail.intakeAttachmentRepair;
  }catch{
    if(sameCase())detail.intakeAttachmentRepair='error';
  }finally{
    if(sameCase())render();
  }
}

function deliveryEntry(entry) {
  const row = entry.deliveries[0];
  const evidence=intakeAttachmentSummary(row);
  const content = mailCardText({entry,dir:'sent',label:deliveryLabel(row)+'・'+deliveryOutcome(row),
    from:'ARA-TECH',to:row.recipient||'未取得',subject:row.subject||'件名未取得',attachments:evidence?.count||'未取得',
    body:tx(row.body||''),controls:(deliveredHtml(row)?historyHtmlButton:'')+(evidence?.content||'')});
  return `<article class="mail-row no-attachments sent" data-timeline-kind="delivery" data-timeline-key="${escape(entry.key)}" data-delivery-id="${escape(row.id)}"><div class="mail-text">${content}</div>${deliveryAttempts(entry.deliveries)}</article>`;
}

function renderConversationTimeline(inquiry) {
  const timeline = conversationEntries(inquiry);
  const receipts = timeline.filter(entry=>conversationRole(entry)==='receipt');
  const entries = timeline.filter(entry=>{
    const role=conversationRole(entry);
    return role!=='internal'&&(role!=='receipt'||inquiry.submission_source!=='public_form');
  });
  const inbound = entries.filter(customerInbound).map(entry => entry.message);
  const newest = !inquiry.recontact_closed_at && inbound.find(message => messageAttention(message, inquiry.attention, inbound));
  const status = detail.messages?.state === 'ready'
    ? (inbound.length ? '' : '<p class="hint" data-customer-mail-empty>確認できた顧客メールはありません。</p>')
    : readBlock('messages', 'メール索引', () => '');
  const deliveries = readBlock('deliveries', '配送記録', () => '');
  const completion = intakeCompletions.get(inquiry.id);
  const notice = intakeCompletionNotice(inquiry.id);
  return (completion?.phase==='ready' ? '' : notice) + status + deliveries + '<div class="mail-list" aria-label="やり取りの時系列">' +
    entries.map(entry => {
      if (entry.kind === 'form') return formEntry(inquiry, entry, receipts);
      const prefix = completion?.phase==='ready' && entry.deliveries.some(row=>row.id===completion.delivery.id) ? notice : '';
      if (entry.kind === 'delivery') return prefix + deliveryEntry(entry);
      return prefix + renderTimelineMail(entry, entry.message === newest);
    }).join('') + '</div>';
}

function renderTimelineMail(entry, isNew) {
  const r = entry.message;
  const inbound = customerInbound(entry);
  const dir = inbound ? 'received' : r.direction === 'outbound' || entry.deliveries.length ? 'sent' : 'unknown';
  const delivery = entry.deliveries[0];
  const label = delivery ? deliveryLabel(delivery) + '・' + deliveryOutcome(delivery)
    : inbound ? 'お客様からのメール' : dir === 'sent' ? 'ARA-TECHからの送信' : '方向未取得';
  const atts = conversationAttachments(entry);
  const evidence=intakeAttachmentSummary(delivery);
  const badges = (isNew?'<span class="tiny new">NEW・要確認</span>':'')+
    (r.index_state==='not_indexed'?'<span class="tiny warning">索引未保存・確認状態未取得</span>':'');
  const inquiry=current();
  const replyRestriction = passiveMail?'閲覧専用モードでは返信を編集・送信できません。'
    : (inquiry.deleted_at||isClosedCase(inquiry)&&(inquiry.case_type!=='PA_EVENT'||!closedFollowup(inquiry)||inquiry.closedFollowup?.dispatch_locked||r.gmail_message_id!==inquiry.closedFollowup?.reply_source_id))?'この返信元は完了済み案件の対応対象として確認できません。'
    : r.index_state==='not_indexed'?'索引未登録のため返信元を確定できません。':'';
  const reply = inbound && detail.deliveries?.state==='ready'
    ? '<button type="button" class="action quiet mail-reply-button" data-reply-message="'+escape(r.gmail_message_id)+'" '+
      (replyRestriction?'disabled title="'+escape(replyRestriction)+'"':'')+'>返信</button>'
    : '';
  const content = mailCardText({entry,dir,label,badges,from:r.from_address||'未取得',to:addresses(r.to_addresses),
    cc:r.cc_addresses?.length?addresses(r.cc_addresses):'',subject:r.subject||'件名未提供',
    attachments:evidence?.count||(Array.isArray(r.attachment_metadata)?(r.job_id?r.attachment_metadata.length:atts.length)+'件':'未取得'),
    body:escape(savedExcerpt({body_text:followUpBody(entry)})||savedExcerpt(r)),controls:(r.job_id?`<button type="button" class="lightbtn" data-sent-commercial="${escape(r.job_id)}">送信メールを開く</button>`:dir==='sent'?historyHtmlButton:'')+reply+(evidence?.content||'')});
  return `<article class="mail-row ${dir} ${atts.length?'has-attachments':'no-attachments'}" data-timeline-key="${escape(entry.key)}" data-message="${escape(r.gmail_message_id)}" style="--attachment-slots:${Math.min(atts.length,4)}"><div class="mail-layout"><div class="mail-text">${content}</div>${atts.length?'<aside class="mail-attachments" aria-label="このメールの添付資料"><div class="mail-attachments-title"><strong>添付資料</strong>'+(atts.length>1?'<span class="carousel-arrows"><button type="button" class="carousel-arrow" data-carousel-left aria-label="添付を左へ" title="続きの添付を表示">‹</button><button type="button" class="carousel-arrow" data-carousel-right aria-label="添付を右へ" title="先頭の添付へ戻る">›</button></span>':'')+'</div><div class="attachment-strip" data-attachments="'+escape(r.gmail_message_id)+'"></div></aside>':''}</div>${deliveryAttempts(entry.deliveries)}</article>`;
}
function commercialControls(c,label,{allowPaidCase=false}={}){
  const paidCase=allowPaidCase&&c?.status==='closed';
  const cancellationCase=allowPaidCase&&c?.status==='cancelled';
  if(passiveMail||c?.case_type!=='PA_EVENT'||isClosedCase(c)&&!paidCase&&!cancellationCase||c.status==='on_hold'||c.progress?.is_on_hold)return '';
  return `<div class="inlinebtns">${button(label,'commercial-actions','quiet')}</div><div id="commercial-actions-host"></div>`;
}
const supportsOrder = c => ['PA_EVENT','EQUIPMENT_RENTAL'].includes(c?.case_type);
function estimateCommercial(c, section='estimate'){
  if(!supportsOrder(c))return '';
  return readBlock('deskCommercial','商務・原本',s=>{
    const {summary,estimates,offers}=s;
    const labels={sent:'送信済み',reconciled_sent:'照合済み送信',queued:'送信待ち',processing:'送信処理中',
      failed:'送信未完了',definitely_not_sent:'未送信確認済み',unknown:'送信結果確認中'};
    const confirmationHistory=rowsHtml(offers,{
      title:offer=>'確認 '+estimateVersion(offer.version)+' / '+(offer.state==='accepted'?'顧客同意の記録あり':
        offer.state==='revoked'?'失効済み':offer.state==='unknown'?'状態を照合中':
          Date.parse(offer.expires_at)<=Date.now()?'期限切れ':unconfirmedOfferLabel),
      body:offer=>'有効期限 '+date(offer.expires_at)+(offer.snapshot?.customer_acknowledgement?.special_notes
        ?'\n特記事項\n'+offer.snapshot.customer_acknowledgement.special_notes:''),
      time:offer=>offer.issued_at
    });
    const progress=c.progress||{};
    const legacyEvidence=progress.estimate_approved_on&&progress.booking_confirmed_on?`<div class="group" data-legacy-order>
      <h3 class="sectiontitle">旧工程の受注記録</h3>${pair('旧見積承認日',String(progress.estimate_approved_on).slice(0,10))}
      ${pair('旧予約確定日',String(progress.booking_confirmed_on).slice(0,10))}
      ${summary.accepted_contract_id?'':'<p class="hint">送信済み見積の原本と顧客の回答を照合してください。新しい正式受注確認が必要な場合は、正式受注の操作から顧客本人へ確認を依頼できます。</p>'}
    </div>`:'';
    if(section==='formal')return legacyEvidence+
      `<div class="group"><h2 class="sectiontitle">正式確認の履歴</h2>${confirmationHistory}</div>`;
    return pair('現行見積',estimateVersion(summary.current_estimate_version))+pair('正式受注',formalOrderReadback(c,summary))+
      `<div class="tablewrap"><table class="table"><thead><tr><th>見積版 / 発行</th><th>送達</th></tr></thead><tbody>${estimates.map(e=>`<tr><td>${tx(estimateVersion(e.revision_number))}${e.id===summary.current_estimate_revision_id?'（現行）':''} / ${tx(date(e.issued_at))}</td><td>${tx(e.delivery?labels[e.delivery.state]||e.delivery.state:'登録済み / 送信記録なし')}</td></tr>`).join('')||'<tr><td colspan="2">保存済み見積なし</td></tr>'}</tbody></table></div>`;
  });
}
function sentEstimateHistory(){
  return readBlock('sentEstimates','Gmail送信履歴',s=>
    rowsHtml(s.messages||[],{title:r=>r.subject,time:r=>r.sent_at,body:r=>'宛先 '+addresses(r.to_addresses)})+
    (s.unknown?.length?'<div class="read-error">紐付け不明 '+s.unknown.length+'スレッド / 自動確定しません</div>':''));
}
function estimate(c){
  return `<h2 class="sectiontitle">見積・正式受注</h2>
    ${supportsOrder(c)?'<div id="commercial-actions-host"></div>':''}
    <details class="group" id="order-history"><summary>見積・正式受注の履歴</summary>
    <div id="estimate-commercial">${estimateCommercial(c)}</div><div id="formal-commercial">${estimateCommercial(c,'formal')}</div>
    <div id="estimate-original-grid" class="material-grid"></div>
    <h3 class="sectiontitle">Gmail送信済み見積</h3>
    <p class="hint">過去の送信履歴です。現行見積としての有効性は個別にご確認ください。</p>
    <div id="sent-estimate-history">${sentEstimateHistory()}</div><div id="sent-estimate-grid" class="material-grid"></div>
    ${button('再送・失効','resend','quiet',true)}</details>`;
}
async function openDeskCommercial(){
  const c=current(),epoch=selectionEpoch,owner=session?.user?.id;
  const activeTab=tab,label=activeTab==='invoice'?'請求・入金の操作':'見積・正式受注の操作';
  const host=$('commercial-actions-host');
  if(!host||!owner||detail.commercialPanel?.loading)return;
  const controller=new AbortController();
  const previous=detail.commercialPanel;
  previous?.controller.abort();
  const panel=previous?.panel||document.createElement('section');
  panel.className='group';
  panel.setAttribute('aria-label',label);
  panel.textContent='状態を取得中…';
  const operation={controller,panel,loading:true};
  detail.commercialPanel=operation;
  host.append(panel);
  const stillCurrent=()=>!controller.signal.aborted&&epoch===selectionEpoch&&selected===c.id
    &&tab===activeTab&&session?.user?.id===owner;
  try{
    const {renderDeskConfirmationActions,renderDeskBillingActions}=await import('/js/pa-commercial-admin.js?v=paui114-commercial-readback');
    if(!stillCurrent())return;
    const renderActions=activeTab==='invoice'?renderDeskBillingActions:renderDeskConfirmationActions;
    await renderActions(panel,{
      case:c, signal:controller.signal, getCurrentCase:()=>stillCurrent()?current():null,
      inlineOrder:activeTab==='estimate',readOnly:passiveMail,orderPreviewEvidence,
      openArchivedDocument, showSavedSentCommercial,
      editingRestricted:isClosedCase(c)||c.status==='on_hold'||c.progress?.is_on_hold,
      readOrderOriginal:documentId=>api('/data/document/'+c.id+'/'+documentId,{blob:true}),
      sentCommercial: receipt=>{
        if(session?.user?.id!==owner)return;
        commercialCompletions.set(c.id,{receipt,phase:'pending'});
        if(c.id!==selected)return;
        void refreshCommercialDelivery(c.id);
        if(!stillCurrent())return;
        void Promise.allSettled([loadDeskCommercial(c.id,epoch,{force:true}),loadSurface('commercial','/data/commercial/'+c.id,epoch),
          loadSurface('audit','/data/case/'+c.id+'/audit',epoch)]).then(()=>{if(stillCurrent())void openDeskCommercial();});
      },
      refreshOrderReadback:()=>loadDeskCommercial(c.id,epoch,{force:true}),
      confirmationDraft:mailDrafts.forCase(owner,c.id,'confirmation'),
      estimateDraft:mailDrafts.forCase(owner,c.id,'estimate'),
      invoiceDraft:mailDrafts.forCase(owner,c.id,'invoice'),
      readSnapshot:()=>loadDeskCommercial(c.id,epoch,{force:detail.deskCommercial?.state==='error'}),
      privacy:{money:privateMoney,text:privateText,frame:privateFrame,releaseFrame:releasePrivateFrame,reset:resetPrivacy,
        setAmount:setPrivateAmount,readAmount:readPrivateAmount,releaseAmount:releasePrivateAmount},
      getAccessToken:async()=>{
        if(!stillCurrent())return null;
        let fresh;
        try{fresh=await workspaceAuth.restore();}
        catch{if(stillCurrent())signOut(false);return null;}
        if(!stillCurrent())return null;
        if(fresh?.user?.id!==owner){signOut(false);return null;}
        session=fresh;
        return fresh.access_token;
      },
      refreshCommercial:async({closed=false,reopened=false}={})=>{
        if(!stillCurrent())return;
        if(closed)panel.textContent='案件は完了しました。';
        const reload=[loadSurface('commercial','/data/commercial/'+c.id,epoch),
          loadDeskCommercial(c.id,epoch,{force:true}).catch(()=>{})];
        if(activeTab==='invoice')reload.push(loadSurface('payments','/data/case/'+c.id+'/payments',epoch));
        if(closed||reopened)reload.push(reloadBilledCase(c.id,epoch),loadSurface('audit','/data/case/'+c.id+'/audit',epoch));
        await Promise.all(reload);
        if(!closed&&stillCurrent())await openDeskCommercial();
      }
    });
  }catch{if(stillCurrent()){
    panel.textContent=label+'を開けませんでした。';
    const retry=document.createElement('button');retry.type='button';retry.textContent='再取得';
    retry.onclick=()=>void openDeskCommercial();panel.append(retry);
  }}
  finally{operation.loading=false;}
}
async function reloadBilledCase(id,epoch){
  try{
    const result=await api('/data/cases');
    if(epoch!==selectionEpoch||selected!==id)return;
    const row=result.cases.find(item=>item.id===id);
    if(!row)throw Error('case_unavailable');
    cases=cases.map(item=>item.id===id?{...item,...row,progress:result.progress.find(p=>p.inquiry_id===id)||null}:item);
    renderList();
    render();
  }catch{
    if(epoch!==selectionEpoch||selected!==id||!detail.commercialPanel)return;
    const message=document.createElement('p');
    message.className='notice';
    message.textContent='保存済みの案件状態を再取得できませんでした。案件一覧を更新してください。';
    detail.commercialPanel.panel.append(message);
  }
}
function invoiceCommercial(c){
  if(c.case_type!=='PA_EVENT')return '';
  return readBlock('deskCommercial','請求',({summary,billings})=>{
    const totals=summary.billing_id
      ? pair('支払期限',summary.due_date)
        +pair('支払予定日',summary.customer_planned_payment_on)
      : '';
    return totals+rowsHtml(billings,{title:b=>b.invoice_policy==='no_separate_invoice'?'請求書を別途発行しない':b.invoice_delivery_state||b.state||'請求記録',
      body:b=>'期限 '+(b.due_date||'未提供')+' / 支払予定 '+(b.customer_planned_payment_on||'未提供'),time:b=>b.created_at});
  });
}
function invoice(c){
  const closure=displayStatus(c)==='owner_payment_completed'
    ? '<div class="group"><h2 class="sectiontitle">完了の根拠</h2>'+
      readBlock('audit','完了の監査履歴',rows=>'<p class="stage-info">'+
        escape(paymentClosureBasis(c,rows)||'今回の完了の根拠を確認できる監査記録がありません')+'</p>')+'</div>'
    : '';
  return `<h2 class="sectiontitle">請求・入金</h2>`+closure+`<div class="group"><h2 class="sectiontitle">請求状態</h2><div id="invoice-commercial">${invoiceCommercial(c)}</div></div><div class="group"><h2 class="sectiontitle">請求に紐付く原本</h2><div id="commercial-original-grid" class="material-grid"></div></div><div class="group"><h2 class="sectiontitle">保存済み入金記録</h2>`+readBlock('payments','入金記録',rows=>rows.length?'<div class="rows">'+rows.map(p=>`<article class="record">${pair('実際の入金日',p.payment_date)+pair('確認日時',date(p.confirmed_at))}${pair('入金方法',PAYMENT_METHOD_LABELS[p.payment_method])}</article>`).join('')+'</div>':'<div class="empty-state">取得成功 / 保存済み入金記録なし（未入金の判定ではありません）</div>')+`</div>`+commercialControls(c,'請求・入金の操作',{allowPaidCase:true});
}
const scheduleNoticeLabels = {
  schedule_request:'日程調整の案内',
  schedule_response_agree_customer:'条件同意の受付確認',
  schedule_response_agree_internal:'条件同意の内部通知',
  schedule_response_question_customer:'確認事項の受付確認',
  schedule_response_question_internal:'確認事項の内部通知',
  schedule_response_decline_customer:'見送りの受付確認',
  schedule_response_decline_internal:'見送りの内部通知',
  schedule_result_confirmed:'日程確定の通知',
  schedule_result_unavailable:'日程確保不可の通知'
};
function canManageScheduleLink(c){
  return !passiveMail&&c?.case_type==='PA_EVENT'&&session?.user?.id&&Number.isSafeInteger(c.revision)
    &&detail.tokens?.state==='ready'&&!isClosedCase(c)&&!c.progress?.is_on_hold
    &&!['on_hold','schedule_confirmed'].includes(c.status)&&c.schedule_state!=='completed'
    &&!c.progress?.formal_contract_id&&!c.commercialSummary?.accepted_contract_id;
}
function openScheduleLink(action){
  const inquiry=current(),ownerId=session?.user?.id,epoch=selectionEpoch;
  if(tab!=='schedule'||!canManageScheduleLink(inquiry))return;
  const latest=getRows('tokens')[0];
  if(action==='revoke'&&(!latest||latest.revoked_at||latest.answered_at))return;
  const isCurrent=()=>epoch===selectionEpoch&&selected===inquiry.id&&tab==='schedule'&&session?.user?.id===ownerId;
  scheduleLinkEditor.open({inquiry,latest,action,isCurrent,save:async(input,token)=>{
    const {updateScheduleLink}=await import('./integration.mjs');
    const result=await updateScheduleLink({ownerId,stillCurrent:isCurrent,input});
    if(!isCurrent())return;
    const [snapshot,tokens]=await Promise.all([api('/data/cases'),api('/data/case/'+inquiry.id+'/tokens')]);
    if(!isCurrent())return;
    const row=snapshot.cases.find(item=>item.id===inquiry.id),stored=tokens[0];
    if(result.case_id!==inquiry.id||row?.revision!==result.case_revision||row.status!==result.case_status
      ||stored?.id!==result.token_id||Boolean(stored.revoked_at)!==(action==='revoke')
      ||(action==='issue'&&Date.parse(stored.expires_at)!==Date.parse(result.expires_at))){
      throw Error('schedule_readback_required');
    }
    const progress=snapshot.progress.find(item=>item.inquiry_id===inquiry.id)||null;
    cases=cases.map(item=>item.id===inquiry.id?{...item,...row,progress}:item);
    detail.tokens={state:'ready',value:tokens};
    detail.scheduleLink=token?{tokenId:stored.id,url:'https://ara-tech.cc/pa-schedule-confirm.html?token='+encodeURIComponent(token)}:null;
    detail.scheduleNotice=action==='issue'?'日程調整リンクを発行しました。':'日程調整リンクを失効しました。';
    updateFilters();renderList();render();
    void loadSurface('audit','/data/case/'+inquiry.id+'/audit',epoch);
  }});
}
function canSendSchedule(c,kind){
  if(!canManageScheduleLink(c)||detail.scheduleMailUnverified)return false;
  if(kind==='request'){
    const token=getRows('tokens')[0];
    return token?.id&&!token.revoked_at&&!token.answered_at&&Date.parse(token.expires_at)>Date.now();
  }
  return c.status==='schedule_adjusting'&&getRows('responses')?.[0]?.decision==='agree';
}
async function openScheduleMail(kind){
  const inquiry=current(),epoch=selectionEpoch,owner=session?.user?.id;
  if(tab!=='schedule'||!canSendSchedule(inquiry,kind)||detail.scheduleMailController)return;
  const caseDetail=detail,controller=new AbortController();
  caseDetail.scheduleMailController=controller;
  const sameCase=()=>epoch===selectionEpoch&&selected===inquiry.id&&session?.user?.id===owner;
  const isCurrent=()=>sameCase()&&tab==='schedule'&&!controller.signal.aborted;
  let dispatchStarted=false;
  try{
    const {openDeskScheduleMail}=await import('/js/pa-commercial-admin.js?v=paui114-schedule-mail');
    if(!isCurrent())return;
    const result=await openDeskScheduleMail({
      case:inquiry,signal:controller.signal,privacy:{money:privateMoney,text:privateText,frame:privateFrame,releaseFrame:releasePrivateFrame,
        setAmount:setPrivateAmount,readAmount:readPrivateAmount,releaseAmount:releasePrivateAmount},
      request:input=>authenticatedMailRequest(input,isCurrent,{endpoint:'/api/pa-mail',timeout:65000}),
      onDispatch:()=>{dispatchStarted=true;caseDetail.scheduleMailUnverified=true;}
    },{kind,url:caseDetail.scheduleLink?.url});
    if(!result||!sameCase())return;
    const [snapshot,deliveries]=await Promise.all([api('/data/cases'),api('/data/case/'+inquiry.id+'/deliveries')]);
    if(!sameCase())return;
    const row=snapshot.cases.find(item=>item.id===inquiry.id);
    const sent=deliveries.find(item=>item.id===result.delivery?.id&&item.inquiry_id===inquiry.id&&item.status==='sent'&&item.gmail_message_id);
    if(!row||!sent||(kind!=='request'&&row.status!==result.case_state?.result_status))throw Error('schedule_readback_required');
    const progress=snapshot.progress.find(item=>item.inquiry_id===inquiry.id)||null;
    cases=cases.map(item=>item.id===inquiry.id?{...item,...row,progress}:item);
    detail.deliveries={state:'ready',value:deliveries};
    detail.scheduleMailUnverified=false;
    detail.scheduleNotice='Gmailへの送達記録を確認しました。';
    updateFilters();renderList();render();
    void loadSurface('audit','/data/case/'+inquiry.id+'/audit',epoch);
  }catch(error){
    if(!sameCase())return;
    if(!dispatchStarted||error.beforeDispatch)detail.scheduleMailUnverified=false;
    detail.scheduleNotice=detail.scheduleMailUnverified?'送信結果を確定できません。再送する前に配送記録とGmailを確認してください。':
      '送信内容を確認できませんでした。案件と日程の状態を再取得してください。';
    if(tab==='schedule')render();
  }finally{
    if(caseDetail.scheduleMailController===controller)delete caseDetail.scheduleMailController;
  }
}
function schedule(c){
  const p=c.progress||{};
  const tokens=readBlock('tokens','日程URL状態',rows=>{
    const latest=rows[0];
    if(!latest)return '<div class="empty-state">取得成功 / 保存済み日程URL記録なし</div>';
    const currentLink=detail.scheduleLink?.tokenId===latest.id&&!latest.revoked_at&&!latest.answered_at
      &&Date.parse(latest.expires_at)>Date.now()?detail.scheduleLink.url:'';
    return pair('URL状態',scheduleState(latest))+pair('発行',timelineDate(latest.issued_at))+
      pair('期限',timelineDate(latest.expires_at))+pair('回答',timelineDate(latest.answered_at))+
      (currentLink?`<label class="field">発行した専用リンク <input readonly value="${escape(currentLink)}" autocomplete="off"></label>`:'');
  });
  const answers=readBlock('responses','日程回答',rows=>rowsHtml(rows,{
    title:scheduleResponseLabel,
    body:r=>[r.respondent_name?'回答者 '+r.respondent_name:null,r.organization?'団体 '+r.organization:null,
      r.question_details?'確認事項 '+r.question_details:null,
      r.authority?'条件同意の権限 '+({yes:'ある',no:'ない',unknown:'分からない'}[r.authority]||r.authority):null,
      r.confirmation_name?'確認者 '+r.confirmation_name:null,r.terms_version?'規約版 '+r.terms_version:null,
      r.event_date,r.event_time,r.venue,r.request_summary,r.additional_notes,r.notes].filter(Boolean).join(' / '),
    time:r=>r.submitted_at||r.responded_at||r.created_at,formatTime:timelineDate
  }));
  const notices=readBlock('deliveries','案内記録',rows=>rowsHtml(rows.filter(r=>/schedule|日程/i.test(r.message_type||'')),{
    title:r=>scheduleNoticeLabels[r.message_type]||'日程連絡',
    body:r=>{
      const outcome=deliveryOutcome(r);
      return outcome==='配送結果未確定'?outcome+' / 再送前に履歴を確認':outcome;
    },
    time:deliveryDate,formatTime:timelineDate
  }));
  const latest=getRows('tokens')?.[0];
  const linkActions=canManageScheduleLink(c)
    ? button(latest&&!latest.revoked_at&&!latest.answered_at?'日程調整リンクを再発行':'日程調整リンクを発行','schedule-issue','quiet')+
      (latest&&!latest.revoked_at&&!latest.answered_at?button('日程調整リンクを失効','schedule-revoke','quiet'):''):'';
  const mailActions=(canSendSchedule(c,'request')?button('日程案内を送る','schedule-send-request','blue'):'')+
    (canSendSchedule(c,'confirmed')?button('日程確保を知らせる','schedule-send-confirmed','blue')+
      button('日程確保不可を知らせる','schedule-send-unavailable','quiet'):'');
  return `${appointmentSection(c)}<div class="toolbar">${button('‹ 概要に戻る','overview','quiet')}${flag('amber','日程調整')}</div>
    <div class="schedule-hero pro-schedule-state"><strong>${escape(statusText(c))}</strong></div>
    <div class="facts">${fact('確保日',p.confirmed_event_date)}${fact('確保時間',p.confirmed_event_time)}${fact('予約確定',p.booking_confirmed_on)}</div>
    ${detail.eventDateHelp&&!passiveMail?`<div class="inlinebtns">${button('開催日管理を開く','','quiet',true)}</div>`:''}
    <div class="group"><h2 class="sectiontitle">URL・期限・失効状態</h2>${tokens}</div>
    <div class="group"><h2 class="sectiontitle">顧客回答</h2>${answers}</div>
    <div class="group"><h2 class="sectiontitle">日程案内・確定通知</h2>${notices}</div>
    ${detail.scheduleNotice?`<p class="notice" role="status">${escape(detail.scheduleNotice)}</p>`:''}
    <div class="inlinebtns" style="margin-top:12px">${linkActions}${mailActions}</div>`;
}
function appointmentSection(c){
  const records=appointments.filter(row=>row.inquiry_id===c.id);
  const list=records.map(row=>`<div class="agenda-item" style="border-left:3px solid ${caseColor(c.id)}">
    <time>${escape(dateWithWeekday(row.appointment_date))}</time><span>${escape(appointmentTime(row))}</span>
    <strong>${tx(row.title)}</strong><span>${tx(row.location||'')}</span>
    ${passiveMail?'':`<button type="button" class="lightbtn" data-appointment-edit="${escape(row.id)}">編集</button>`}
    ${row.memo?`<div class="agenda-memo">${tx(row.memo)}</div>`:''}</div>`).join('');
  let form='';
  if(appointmentEditor&&!passiveMail){
    const row=appointmentEditor,options=cases.filter(item=>!item.deleted_at).map(item=>`<option value="${escape(item.id)}" ${item.id===(row.case_id||c.id)?'selected':''}>${tx(item.event_name||item.inquiry_number||'案件')}</option>`).join('');
    form=`<form id="appointment-form"><label class="field">案件 <select name="case_id" ${row.id?'disabled':''}>${options}</select></label><label class="field">予定名 <input name="title" maxlength="200" required value="${escape(row.title||'')}"></label><label class="field">日付 <span id="appointment-written-date"></span><input name="appointment_date" type="date" data-desk-date="appointment-written-date" required value="${escape(row.appointment_date||'')}"></label>${clockField('start_time','開始時間',(row.start_time||'').slice(0,5),escape)}${clockField('end_time','終了時間',(row.end_time||'').slice(0,5),escape)}<label class="field">場所 <input name="location" maxlength="500" value="${escape(row.location||'')}"></label><label class="field">メモ <textarea name="memo" maxlength="4000">${escape(row.memo||'')}</textarea></label><div class="inlinebtns"><button class="action blue" type="submit" ${appointmentBusy||appointmentLocked?'disabled':''}>保存</button><button class="action quiet" type="button" data-appointment-cancel ${appointmentBusy?'disabled':''}>キャンセル</button>${row.id?`<button type="button" class="lightbtn" data-appointment-delete="${escape(row.id)}">削除</button>`:''}</div><p id="appointment-status"  role="status">${appointmentLocked?'保存結果を更新して確認してください。':''}</p></form>`;
  }
  return `<div class="group"><h2 class="sectiontitle">案件関連予定</h2>${appointmentError?'<p role="status">予定を取得できませんでした。更新して再確認してください。</p>':list}${!passiveMail&&!appointmentEditor?'<button type="button" class="action quiet" data-appointment-new>予定を追加</button>':''}${form}</div>`;
}
function protectAudit(value,key=''){
  if(/amount|price|total|balance|subtotal|fee|cost|金額|請求額|見積額/i.test(key)&&value!==null&&value!==undefined)return typeof value==='number'||/^\d+(?:\.\d+)?$/.test(String(value))?privateMoney(Number(value)):privateText(value);
  if(/token|password|secret|authorization|credential|refresh/i.test(key))return '非表示';
  if(Array.isArray(value))return value.map(v=>protectAudit(v,key));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,protectAudit(v,k)]));
  return typeof value==='string'?privateText(value):value;
}
function orderArchiveButtons(offer){
  const state={active:'回答待ち',accepted:'成立',revoked:'失効',unknown:'状態未確認'}[offer.state]||'状態未確認';
  const label=offer.snapshot?.terms?.confirmation_title||'正式受注確認書';
  const id=escape(offer.id);
  const archived=`<button class="lightbtn" type="button" data-archive-offer="${id}" data-copy="issued">${tx(label)} 第${offer.version}版（発行時）</button>`;
  const accepted=offer.state==='accepted'?`<button class="lightbtn" type="button" data-archive-offer="${id}" data-copy="accepted">成立控え 第${offer.version}版</button>`:'';
  return `<div class="inlinebtns">${archived}${accepted}<span class="hint">${state}</span></div>`;
}
function commercialFacts(){
  return detail.deskCommercial?.state==='ready'?detail.deskCommercial.value:null;
}
async function openArchivedDocument(offer,copy){
  const id=selected,epoch=selectionEpoch;
  try{
    const blob=await api('/data/archived-confirmation/'+id+'/'+offer.id+'/'+offer.version+'/'+copy,{blob:true});
    if(id!==selected||epoch!==selectionEpoch)return;
    const {openArchivedPdf}=await import('/js/pa-order-review.mjs');
    if(id!==selected||epoch!==selectionEpoch)return;
    openArchivedPdf(blob,offer.version,copy);
  }catch(error){
    if(id!==selected||epoch!==selectionEpoch)return;
    const reason=error.message==='archived_receipt_missing'?'保存済みの成立控えがありません。':'発行時の条件または見積原本の一致を確認できず、書類を開けません。';
    openInfo('第'+offer.version+'版の確認書','<p>'+reason+'</p>');
  }
}
function activityLabel(action){
  const known=auditLabel(action);
  if(known!=='業務記録')return known;
  if(action==='paui133_business_closed')return '案件の対応を完了';
  if(/payment/.test(action))return '入金記録を更新';
  if(/invoice/.test(action))return '請求書の手続き';
  if(/estimate|quote/.test(action))return '見積書の手続き';
  if(/offer|contract|confirmation/.test(action))return '正式受注の手続き';
  if(/mail|delivery|reply/.test(action))return 'メールの処理';
  if(/schedule|appointment/.test(action))return '日程を更新';
  return '案件情報を更新';
}
function businessEvents(){
  const data=commercialFacts();
  const events=[];
  for(const offer of data?.offers||[]){
    const jobs=(data.outbox||[]).filter(job=>job.aggregate_id===offer.id&&job.job_kind==='confirmation'&&job.inquiry_id===selected);
    const sent=jobs.find(job=>job.state==='sent');
    const job=sent||jobs[0];
    const outcome=sent?'送信済み':job?.state==='failed'?'送信失敗':job?.state==='unknown'?'送信結果未確定':'発行済み';
    const at=sent?.sent_at||sent?.finished_at||offer.issued_at;
    events.push({kind:'order',at,title:`担当者が${offer.snapshot?.terms?.confirmation_title||'正式受注確認書'} 第${offer.version}版を発行${job?'・'+outcome:''}`,html:
      (job?.recipient?fact('宛先',job.recipient):'')+orderArchiveButtons(offer)+
      (sent?`<button type="button" class="lightbtn" data-sent-commercial="${escape(sent.id)}">送信メールを開く</button>`:'')});
  }
  for(const estimate of data?.estimates||[]){
    events.push({kind:'quote',at:estimate.issued_at,title:`担当者が見積 第${estimate.revision_number}版を登録`,
      html:`<button type="button" class="lightbtn" data-action="estimate">見積・正式受注を開く</button>`});
  }
  const mail=conversationEntries(current()).filter(row=>row.kind==='mail'&&!row.deliveries.some(internalNotification));
  const commercialIds=new Set((data?.outbox||[]).filter(job=>job.job_kind==='confirmation'&&job.inquiry_id===selected&&job.provider_message_id).map(job=>job.provider_message_id));
  for(const item of mail){
    if(commercialIds.has(item.message.gmail_message_id))continue;
    const incoming=item.message.direction==='inbound';
    events.push({kind:'mail',at:item.at,title:(incoming?'顧客から受信':'担当者から送信')+' ／ '+(item.message.subject||'件名なし'),
      html:`<button type="button" class="lightbtn" data-action="conversation">やり取りを開く</button>`});
  }
  for(const row of getRows('audit')||[]){
    if(['inquiry_registered','manual_case_created','case_progress_updated','case_basics_updated','schedule_result_finalized','payment_confirmed_and_closed','payment_confirmed_and_closed_v5','owner_payment_completion_confirmed','case_reopened_v5','case_closed_for_recontact','case_reopened_from_reply','paui133_business_closed'].includes(row.action))
      events.push({at:row.occurred_at,title:activityLabel(row.action),html:''});
  }
  events.sort((a,b)=>(Date.parse(b.at)||0)-(Date.parse(a.at)||0));
  return events;
}
function businessHistory(){
  const events=businessEvents();
  return events.length?`<div class="rows">${events.map(item=>`<article class="record" data-activity="${item.kind||'case'}">
    <div class="record-head"><strong>${tx(item.title)}</strong><time class="record-date">${escape(timelineDate(item.at))}</time></div>${item.html}</article>`).join('')}</div>`
    :'<p class="hint">表示できる業務履歴がありません。</p>';
}
function history(){
  const records=readBlock('audit','監査履歴',rows=>rows.length?'<div class="rows">'+rows.map(row=>`
    <article class="record">
      <div class="record-head"><strong>${tx(auditLabel(row.action))}</strong><time class="record-date">${escape(date(row.occurred_at))}</time></div>
      <details><summary>監査の詳細</summary>${pair('操作コード',row.action)}
        <pre class="record-body">${tx(typeof row.details==='string'?row.details:JSON.stringify(protectAudit(row.details||{}),null,2))}</pre>
      </details>
    </article>`).join('')+'</div>':'<div class="empty-state">保存済み記録なし</div>');
  const internal=readBlock('deliveries','内部通知',rows=>{
    const notices=rows.filter(internalNotification);
    return notices.length?'<div class="rows">'+notices.map(row=>`<article class="record">
      <div class="record-head"><strong>${tx('内部通知・'+deliveryOutcome(row))}</strong>
        <time class="record-date">${escape(date(deliveryDate(row)))}</time></div>
      <div class="record-body">${tx(row.subject||'件名未取得')}</div>
      ${row.body?`<details><summary>通知本文</summary><pre class="record-body">${tx(row.body)}</pre></details>`:''}
      </article>`).join('')+'</div>':'<div class="empty-state">保存済み記録なし</div>';
  });
  return `<div class="group"><h2 class="sectiontitle">業務履歴</h2><select aria-label="履歴の種別" id="activity-kind"><option value="">すべて</option><option value="mail">メール</option><option value="quote">見積</option><option value="order">正式受注</option><option value="case">案件</option></select><p hidden id="activity-empty">該当する履歴はありません</p>${businessHistory()}</div>
    <details class="group"><summary>監査記録・内部通知</summary>${records}${internal}</details>`;
}
function materialItems(){
  const portal=detail.materials?.state==='ready'?flattenMaterials(detail.materials.value):[];
  const commercial=detail.commercial?.state==='ready'?commercialMaterials(detail.commercial.value):[];
  const issued=(commercialFacts()?.offers||[]).filter(o=>o.inquiry_id===selected).flatMap(o=>
    (o.state==='accepted'?['issued','accepted']:['issued']).map(copy=>{
      const title=(copy==='issued'?(o.snapshot?.terms?.confirmation_title||'正式受注確認書')+'（発行時条件から再生成）':'成立控え')+' 第'+o.version+'版';
      return {key:'archive:'+o.id+':'+copy,asset_id:o.id,copy,source:'commercial',asset_kind:'archive',
        title,filename:title+'.pdf',mime_type:'application/pdf',version_label:o.version,updated_at:o.issued_at,
        change:copy==='issued'?'発行時版':'保存済み',access_scope:'管理画面',versions:[]};
    }));
  const unique=new Map([...portal,...commercial,...issued].map(d=>[d.key,d]));return [...unique.values()];
}
function materialIndexStatus(){
  return [['materials','資料ポータルの索引','資料索引'],['commercial','商務原本の索引','商務原本の索引']].map(([name,label,loadingLabel])=>{
    const state=detail[name];
    if(state?.state==='error')return errorBlock(state.error,label);
    return state?.state==='ready'?'':`<div class="load-state">${loadingLabel}を取得中…</div>`;
  }).join('');
}
function documents(c){
  const management=passiveMail?'':`<a class="action quiet" href="/pa/cases/${encodeURIComponent(c.id)}/portal" target="_blank" rel="noopener noreferrer">資料の登録・版と共有を管理 ↗</a>`;
  return `<div class="pro-panel-heading"><h2 class="sectiontitle">資料</h2>${management}</div><div class="files-controls"><input id="material-search" class="search" type="search" placeholder="資料名で検索" aria-label="資料名で検索"><select id="material-type" class="search" aria-label="資料の種別"><option value="all">すべての種別</option><option value="commercial">取引書類</option><option value="other">その他の資料</option><option value="unknown">分類未確認</option></select><span class="file-count" id="file-count"></span></div><p class="hint" style="margin:0 0 10px">資料を選んで原本を開きます。原本の閲覧権限は取得時に検証します。</p><div id="material-index-status"></div><div id="material-grid" class="material-grid"></div><p class="hint">未取得・権限拒否・原本未登録を区別。公開区分が未提供の場合は所有者から推定しません。</p>`;
}
function renderMailPreviews(){
  const id=selected,epoch=selectionEpoch;
  const containers=new Map([...central.querySelectorAll('[data-message]')].map(node=>[node.dataset.message,node]));
  const deliveries=new Map([...central.querySelectorAll('[data-delivery-id]')].map(node=>[node.dataset.deliveryId,node]));
  const valid=()=>selected===id&&selectionEpoch===epoch&&tab==='conversation';
  for(const entry of conversationEntries(current())){
    if(entry.kind==='form')continue;
    const row=entry.message;
    if(!row){
      const delivery=entry.deliveries[0];
      const container=deliveries.get(delivery.id);
      if(container)bodyView.mount(container,id,null,valid,{delivery,displayText:privateText});
      continue;
    }
    const container=containers.get(row.gmail_message_id);
    if(!container)continue;
    const items=conversationAttachments(entry),strip=container.querySelector('[data-attachments]');
    if(strip){
      const g=createMailAttachmentCarousel({isCurrent:()=>selected===id&&selectionEpoch===epoch&&tab==='conversation',requestBlob:item=>{
        const downloadOnly=!['application/pdf','image/png','image/jpeg','image/webp'].includes(item.mime_type);
        if(item.commercialJob)return api('/data/sent-commercial/'+id+'/'+item.commercialJob+'/'+item.index,{blob:true});
        const live=item.read_route==='live';
        const route=live?'mail-live-attachment':'mail-attachment';
        const parts=[id,...(live?[item.gmail_thread_id]:[]),item.message_id,item.asset_id].map(encodeURIComponent);
        const attachmentPath='/data/'+route+(downloadOnly?'-download':'')+'/'+parts.join('/');
        const verifiedPath=item.intakePreview&&(downloadOnly?item.intakePreview.replace(/\/preview$/u,''):item.intakePreview);
        return api(verifiedPath||attachmentPath,{blob:true});
      }});
      mailGalleries.push(g);g.mount(strip,items);
    }
    if(!row.job_id)bodyView.mount(container,id,row,valid,{fallback:followUpBody(entry)});
  }
}
function renderGallery(){
  const id=selected,epoch=selectionEpoch;
  delete detail.materialIndexPending;
  $('material-index-status').innerHTML=materialIndexStatus();
  gallery?.dispose();gallery=createGallery({
    isCurrent:()=>selected===id&&selectionEpoch===epoch&&tab==='documents',
    requestBlob:item=>api(item.asset_kind==='archive'?'/data/archived-confirmation/'+id+'/'+item.asset_id+'/'+item.version_label+'/'+item.copy:item.asset_kind==='document'?'/data/document/'+id+'/'+item.asset_id:'/data/material/'+id+'/'+item.asset_kind+'/'+item.asset_id,{blob:true}),
    onPreviewClose:item=>{
      if(!detail.materialIndexPending)return;
      renderGallery();
      $('material-grid').querySelector(`[data-material-key="${CSS.escape(item.key)}"]`)?.focus({preventScroll:true});
    }
  });
  const items=materialItems(),q=($('material-search')?.value||'').toLocaleLowerCase('ja');
  const type=$('material-type')?.value||'all';
  const filtered=items.filter(d=>{
    const kind=d.source==='commercial'?'commercial':(['timetable','script','layout','performer','photo'].includes(d.category)||d.asset_kind==='photo')?'other':'unknown';
    return (d.title+' '+d.filename).toLocaleLowerCase('ja').includes(q)&&(type==='all'||type===kind);
  });
  $('file-count').textContent='取得済み '+filtered.length+'資料'+(detail.materials?.state==='error'||detail.commercial?.state==='error'?' / 一部未取得':'');
  gallery.mount($('material-grid'),filtered);
  for(const item of filtered.filter(d=>d.asset_kind==='archive')){
    const button=$('material-grid').querySelector('[data-material-key="'+CSS.escape(item.key)+'"]');
    button.dataset.archiveOffer=item.asset_id;button.dataset.copy=item.copy;
    button.onclick=null;
  }
  if(items.length&&!filtered.length) $('material-grid').innerHTML='<div class="empty-state">条件に一致する資料はありません</div>';
  $('material-search').oninput=()=>{resetPrivacy();renderGallery();};
  $('material-type').onchange=()=>{resetPrivacy();renderGallery();};
}
function openLegacy(){if(!passiveMail&&current())window.open(legacyUrl(selected), '_blank', 'noopener,noreferrer');}
function renderEstimateOriginals(){
  const section=tab,host=$(section==='estimate'?'estimate-original-grid':'commercial-original-grid'),id=selected,epoch=selectionEpoch;
  if(!host)return;
  if(estimateOriginalGallery?.previewSource()){detail.estimateOriginalPending=true;return;}
  estimateOriginalGallery?.dispose();estimateOriginalGallery=null;delete detail.estimateOriginalPending;
  const state=detail.commercial;
  if(state?.state!=='ready'){host.innerHTML=state?.state==='error'?errorBlock(state.error,'見積原本'):'<div class="load-state">見積原本を取得中…</div>';return;}
  const snapshot=state.value,estimates=snapshot.estimates||[],summary=detail.deskCommercial?.value?.summary;
  const invoiceDocumentIds=new Set((snapshot.billings||[]).map(row=>row.invoice_document_id).filter(Boolean));
  const items=commercialMaterials(snapshot).filter(item=>section==='estimate'?estimates.some(estimate=>estimate.document_id===item.asset_id):invoiceDocumentIds.has(item.asset_id)).map(item=>{
    const estimate=estimates.find(row=>row.document_id===item.asset_id),labels=[];
    const delivery=detail.deskCommercial?.value?.estimates?.find(row=>row.id===estimate?.id)?.delivery;
    if(estimate?.id===summary?.current_estimate_revision_id)labels.push('現行');
    if(estimate?.id===summary?.accepted_estimate_revision_id)labels.push('顧客合意版');
    if(['sent','reconciled_sent'].includes(delivery?.state))labels.push('送付済み');
    return {...item,change:labels.join(' / ')||'保存済み'};
  });
  estimateOriginalGallery=createGallery({isCurrent:()=>selected===id&&selectionEpoch===epoch&&tab===section,
    requestBlob:item=>api('/data/document/'+id+'/'+item.asset_id,{blob:true}),
    onPreviewClose:()=>{if(detail.estimateOriginalPending)renderEstimateOriginals();}});
  estimateOriginalGallery.mount(host,items);
}
function renderSentEstimateGallery(){
  const id=selected,epoch=selectionEpoch,messages=getRows('sentEstimates')?.messages;
  gallery?.dispose();gallery=null;
  if(!messages)return;
  gallery=createGallery({isCurrent:()=>selected===id&&selectionEpoch===epoch&&tab==='estimate',
    requestBlob:item=>api('/data/sent-estimate-attachment/'+id+'/'+encodeURIComponent(item.message_id)+'/'+encodeURIComponent(item.asset_id),{blob:true})});
  gallery.mount($('sent-estimate-grid'),messages.flatMap(mailAttachments),{compact:true,showSource:true});
}
function conversationScrollContainer(){
  for(let node=central;node;node=node.parentElement){
    if(node.scrollHeight>node.clientHeight&&/^(auto|scroll)$/u.test(getComputedStyle(node).overflowY))return node;
  }
  return document.scrollingElement;
}
function render(){
  const intakeFocus = detail.intakeComposer?.contains(document.activeElement) ? document.activeElement : null;
  const orderFocus = detail.commercialPanel?.panel.contains(document.activeElement) ? document.activeElement : null;
  const previousOrderHistory=$('order-history')?.open;
  const readingConversation=tab==='conversation'&&central.querySelector('.mail-list');
  const scrollContainer=readingConversation?conversationScrollContainer():null;
  const savedScroll=scrollContainer?.scrollTop||0;
  const previousReceipt=$('inquiry-automatic-receipt')?.open;
  const previousDiagnostics=$('mail-read-diagnostics')?.open;
  const viewportTop=scrollContainer&&scrollContainer!==document.scrollingElement?scrollContainer.getBoundingClientRect().top:0;
  const anchor=savedScroll>0?[...central.querySelectorAll('[data-timeline-key]')].find(node=>
    node.getClientRects().length&&node.getBoundingClientRect().bottom>viewportTop):null;
  const anchorTop=anchor?.getBoundingClientRect().top;
  resetPrivacy();disposePreviews();renderHeader();renderInspector();
  const c=current();if(!c){delete central.dataset.caseTab;central.innerHTML=pendingAppointmentDate&&!passiveMail?`<div class="group"><h2>予定を追加する案件を選択</h2><select id="appointment-case-choice"><option value="">案件を選択</option>${cases.map(item=>`<option value="${escape(item.id)}">${tx(item.event_name||item.inquiry_number||'案件')}</option>`).join('')}</select></div>`:'<div class="empty-state">案件を選択すると、保存済みの実案件情報を表示します。</div>';return;}
  central.dataset.caseTab=tab;
  const html=({overview,conversation,schedule,estimate,invoice,documents,history}[tab]||overview)(c);
  central.innerHTML='<div id="delivery-warning">'+deliveryWarning(c)+'</div>'+commercialCompletionNotice(c.id)+html;
  mountDateTime(central);
  if($('activity-kind'))$('activity-kind').onchange=event=>{
    const value=event.target.value;
    const records=[...central.querySelectorAll('[data-activity]')];
    for(const record of records)record.hidden=!!value&&record.dataset.activity!==value;
    $('activity-empty').hidden=records.some(record=>!record.hidden);
  };
  if(detail.commercialPanel) ($('commercial-actions-host')||central).append(detail.commercialPanel.panel);
  else if(tab==='estimate'&&$('commercial-actions-host'))void openDeskCommercial();
  if(tab==='estimate'&&previousOrderHistory!==undefined)$('order-history').open=previousOrderHistory;
  orderFocus?.focus({preventScroll:true});
  if(tab==='documents')renderGallery();
  if(tab==='estimate'&&!detail.sentEstimates)loadSurface('sentEstimates','/data/sent-estimates/'+selected,selectionEpoch);
  if(tab==='conversation'){
    const receipt=$('inquiry-automatic-receipt');
    if(receipt&&previousReceipt!==undefined)receipt.open=previousReceipt;
    if(previousDiagnostics!==undefined)$('mail-read-diagnostics').open=previousDiagnostics;
    renderMailPreviews();replyComposer.mount($('reply-composer-host'));
    if (detail.intakeComposer) $('intake-composer-host')?.append(detail.intakeComposer);
    if(savedScroll){
      const restored=anchor&&[...central.querySelectorAll('[data-timeline-key]')].find(node=>node.dataset.timelineKey===anchor.dataset.timelineKey);
      scrollContainer.scrollTop=restored?scrollContainer.scrollTop+restored.getBoundingClientRect().top-anchorTop:savedScroll;
    }
    intakeFocus?.focus({preventScroll:true});
  }
  if(tab==='estimate')renderSentEstimateGallery();
  if(['estimate','invoice'].includes(tab))renderEstimateOriginals();
}
async function loadDeskCommercial(id,epoch,{force=false}={}){
  if(epoch!==selectionEpoch||id!==selected)throw new ReadFailure('case_changed',409);
  const existing=detail.deskCommercial;
  if(existing?.state==='loading'&&!force)return existing.promise;
  if(existing?.state==='ready'&&!force)return existing.value;
  const pending={state:'loading'};
  detail.deskCommercial=pending;
  pending.promise=(async()=>{
    const isCurrent=()=>epoch===selectionEpoch&&id===selected&&detail.deskCommercial===pending;
    let value;
    try{
      value=await commercialRead('case',id);
      if(!isCurrent())throw new ReadFailure('case_changed',409);
      if(value?.state?.inquiry_id!==id||value?.summary?.inquiry_id!==id)throw new ReadFailure('case_binding_mismatch',403);
      detail.deskCommercial={state:'ready',value};
    }catch(error){
      if(!isCurrent())throw error;
      detail.deskCommercial={state:'error',error};
    }
    cases=cases.map(item=>item.id===id?{...item,commercialSummary:detail.deskCommercial.value?.summary||null,paymentSummaryFailed:detail.deskCommercial.state!=='ready'}:item);
    updateFilters();
    renderList();
    renderHeader();
    renderInspector();
    const panel=tab==='estimate'?$('estimate-commercial'):tab==='invoice'?$('invoice-commercial'):null;
    if(panel){
      resetPrivacy();
      panel.innerHTML=tab==='invoice'?invoiceCommercial(current()):estimateCommercial(current(),tab);
      if(tab==='estimate'&&$('formal-commercial'))$('formal-commercial').innerHTML=estimateCommercial(current(),'formal');
    }
    if(['estimate','invoice'].includes(tab))renderEstimateOriginals();
    if(tab==='documents'){
      // A late offer read only changes gallery entries. Preserve the controls and any open original.
      if(gallery?.previewSource())detail.materialIndexPending=true;
      else renderGallery();
    }
    if(tab==='history')render();
    if(detail.deskCommercial.state==='error')throw detail.deskCommercial.error;
    return value;
  })();
  return pending.promise;
}
async function loadSurface(name,url,epoch){
  if(epoch!==selectionEpoch)return;
  const pending={state:'loading'};
  detail[name]=pending;
  let result;
  try{result={state:'ready',value:await api(url)};}
  catch(error){result={state:'error',error};}
  // A newer read can start for the same surface without changing the case.
  if(epoch!==selectionEpoch||detail[name]!==pending)return;
  detail[name]=result;
  if(name==='deliveries'&&$('delivery-warning'))$('delivery-warning').innerHTML=deliveryWarning(current());
  if(tab==='documents'){
    renderInspector();
    if(name!=='materials'&&name!=='commercial')return;
    const previewSource=gallery?.previewSource(),updatedSource=name==='materials'?'portal':'commercial';
    // An independent index cannot invalidate the open original. Defer rebuilding
    // the grid until it closes. A refresh of its own index must still replace it.
    if(previewSource&&previewSource!==updatedSource){detail.materialIndexPending=true;return;}
    renderGallery();
    return;
  }
  if(tab==='estimate'){
    renderInspector();
    if(name==='commercial')renderEstimateOriginals();
    // Commercial facts and Gmail history finish independently. Keep their
    // controls and the open Gmail original mounted while other reads resolve.
    if(name==='sentEstimates'){
      $('sent-estimate-history').innerHTML=sentEstimateHistory();
      renderSentEstimateGallery();
    }
    return;
  }
  if(['formal','invoice'].includes(tab)&&name==='commercial'){renderInspector();renderEstimateOriginals();return;}
  render();
}
function discoverMail(){if(current()&&detail.mailCandidates?.state!=='loading')void loadSurface('mailCandidates','/data/mail-candidates/'+selected,selectionEpoch);}
function applyIndexedMail(messages){
  detail.messages={state:'ready',value:messages};
  detail.liveMail=null;
  bodyView.clear();
  if(tab==='conversation')render();
}
async function markSelectedMailHandled(){
  const id=selected,epoch=selectionEpoch,seen=current()?.attention?.last_seen_inbound_at;
  const visible=getRows('messages');
  const same=()=>id===selected&&epoch===selectionEpoch&&tab==='conversation';
  if(passiveMail||!id||!same()||detail.markHandled==='pending'||attention(current()).needsReview!==true||!Number.isFinite(Date.parse(seen||''))||!Array.isArray(visible))return;
  detail.markHandled='pending';render();
  try{
    await authenticatedMailRequest({action:'mark_handled',inquiry_id:id,last_seen_inbound_at:seen,visible_inbound_ids:visible.filter(m=>m.direction==='inbound').map(m=>m.gmail_message_id)},same);
    const rows=await api('/data/case/'+id+'/attention');
    if(!same())return;
    if(!Array.isArray(rows)||rows.length!==1||rows[0].inquiry_id!==id)throw Error('mail_attention_unavailable');
    cases=cases.map(c=>c.id===id?{...c,attention:rows[0],attentionLoaded:true}:c);
    detail.markHandled=rows[0].attention_state==='handled'?'success':'error';
    renderList();render();
  }catch{if(same()){detail.markHandled='error';render();}}
}
function updateClosedFollowupControl(){
  if(tab!=='conversation')return;
  const toolbar=central.querySelector('.pro-panel-heading .toolbar');if(!toolbar)return;
  toolbar.querySelector('[data-action="resolve-closed-reply"]')?.remove();
  toolbar.querySelector('[data-closed-followup-error]')?.remove();
  if(closedFollowup(current())&&!passiveMail){
    const button=document.createElement('button');button.className='action quiet';button.dataset.action='resolve-closed-reply';
    button.disabled=detail.closedFollowup==='pending'||current()?.closedFollowup?.dispatch_locked===true;
    button.textContent=current()?.closedFollowup?.dispatch_locked?'送信結果を確認してください':button.disabled?'保存中…':'顧客対応を完了・不要にする';toolbar.append(button);
  }
  if(detail.closedFollowup==='error'){
    const notice=document.createElement('span');notice.dataset.closedFollowupError='true';notice.setAttribute('role','status');
    notice.textContent='顧客対応を更新できませんでした。再取得して確認してください。';toolbar.append(notice);
  }
}
async function resolveSelectedClosedReply(){
  const id=selected,epoch=selectionEpoch,revision=current()?.closedFollowup?.revision;
  const same=()=>id===selected&&epoch===selectionEpoch&&tab==='conversation';
  if(passiveMail||!same()||!closedFollowup(current())||current()?.closedFollowup?.dispatch_locked||!Number.isSafeInteger(revision)||detail.closedFollowup==='pending')return;
  detail.closedFollowup='pending';updateClosedFollowupControl();
  try{
    await authenticatedMailRequest({action:'resolve_closed_reply',inquiry_id:id,revision},same);
    const rows=await api('/data/case/'+id+'/closed-followup');
    if(!same())return;
    if(!Array.isArray(rows)||rows.length!==1||rows[0].inquiry_id!==id||rows[0].pending!==false)throw Error('closed_reply_unavailable');
    cases=cases.map(c=>c.id===id?{...c,closedFollowup:rows[0]}:c);
    detail.closedFollowup='success';renderList();updateClosedFollowupControl();
  }catch{
    if(!same())return;
    try{
      const rows=await api('/data/case/'+id+'/closed-followup');
      if(same()&&Array.isArray(rows)&&rows.length===1&&rows[0].inquiry_id===id)cases=cases.map(c=>c.id===id?{...c,closedFollowup:rows[0]}:c);
    }catch{}
    if(same()){detail.closedFollowup='error';renderList();updateClosedFollowupControl();}
  }
}
async function checkLiveMail(){
  if(!current()||detail.liveMail?.state==='loading'||replyState.pending(selected))return;
  const id=selected,initialLoad=caseLoad;
  const pending={state:'loading'};
  detail.liveMail=pending;
  discoverMail();
  if(tab==='conversation'){
    $('mail-read-diagnostics').open=true;
    render();
  }
  // A completed sync or verified send clears the live view. A late response
  // belongs to its original loading state, even if another live read has begun.
  try{
    if(initialLoad?.id===id&&initialLoad.epoch===selectionEpoch)await initialLoad.messages;
    if(detail.liveMail!==pending)return;
    const value=await api('/data/mail-live/'+id);
    if(detail.liveMail!==pending)return;
    if(!value||!Array.isArray(value.messages)||value.messages.some(m=>m.inquiry_id!==id))throw new ReadFailure('mail_binding_mismatch',403);
    bodyView.clear();
    detail.liveMail={state:'ready',value};
    detail.messages={state:'ready',value:value.messages};
  }catch(error){
    if(detail.liveMail!==pending)return;
    detail.liveMail={state:'error',error};
  }
  if(tab==='conversation')render();
}
async function selectCase(id,{restoreTab=false}={}){
  if(!cases.some(c=>c.id===id))return;
  if(caseReadConflict){
    if(id===caseReadConflict.id&&!caseReadConflict.latest)return;
    if(caseReadConflict.latest)cases=cases.map(c=>c.id===caseReadConflict.id?caseReadConflict.latest:c);
    else cases=cases.filter(c=>c.id!==caseReadConflict.id);
  }
  caseReadConflict=null;
  const requestedTab=restoreTab?new URL(location.href).searchParams.get('tab'):null;
  const priorTab=requestedTab==='formal'?'estimate':requestedTab;
  ++selectionEpoch;abortRequests();clearDetail();appointmentEditor=null;selected=id;replyState.setCase(id);
  tab=CASE_TABS.has(priorTab)?priorTab:'overview';
  persistCaseView();const epoch=selectionEpoch;
  renderList();render();
  if(tab==='estimate')showMobileOrderWorkspace();
  if(tab==='conversation')void loadCommercialMailHistory(id,epoch);
  if(['documents','history'].includes(tab))void loadDeskCommercial(id,epoch).catch(()=>{});
  if((supportsOrder(current())&&['estimate','formal'].includes(tab))||(current().case_type==='PA_EVENT'&&tab==='invoice')){
    void loadDeskCommercial(id,epoch).catch(()=>{});
  }
  // Read delivery and thread evidence before recovering or syncing the restored conversation.
  const messages=loadSurface('messages','/data/mail/'+id,epoch);
  const promise=Promise.all(['tokens','responses','audit','deliveries','payments','links'].map(name=>loadSurface(name,'/data/case/'+id+'/'+name,epoch)).concat([messages,loadSurface('commercial','/data/commercial/'+id,epoch),loadSurface('materials','/data/materials/'+id,epoch)]));
  caseLoad={id,epoch,promise,messages};await promise;if(epoch===selectionEpoch){await replyState.resumeSent();
    if(commercialCompletions.get(id)?.phase==='pending')void refreshCommercialDelivery(id);
    if(tab==='conversation')void syncSelectedMail();
  }
}
async function refresh({openCaseId,skipRecontact=false,startupTiming}={}){
  caseReadConflict=null;
  ++selectionEpoch;const epoch=++listEpoch;abortRequests();clearDetail();selected=null;cases=[];listError=null;attentionError=null;listLoading=true;
  abortRequests(commercialListRequests);abortRequests(listSyncRequests);
  renderList();render();$('refresh-cases').disabled=true;
  const timeRead=(name,promise)=>startupTiming?promise.finally(()=>{startupTiming[name]=Math.round(performance.now());}):promise;
  const summaries=timeRead('summary',commercialRead('summary',null,{track:commercialListRequests})).then(rows=>
    Array.isArray(rows)?{byId:new Map(rows.map(row=>[row.inquiry_id,row])),failed:false}:{byId:new Map(),failed:true},()=>({byId:new Map(),failed:true}));
  const ownerId=session?.user?.id;
  if(!appointmentBusy)appointmentLocked=false;
  const appointmentRead=timeRead('appointments',integration.readAppointments?.(ownerId).then(rows=>({rows}),()=>({error:true}))||Promise.resolve({error:true}));
  try{
    let [list,att,followups]=await Promise.allSettled([timeRead('cases',api('/data/cases')),timeRead('attention',api('/data/attention')),timeRead('followups',api('/data/closed-followups'))]);
    if(epoch!==listEpoch)return;
    if(list.status!=='fulfilled')throw list.reason;
    const appointmentResult=await appointmentRead;
    if(epoch!==listEpoch)return;
    appointmentError=appointmentResult.error||null;
    appointments=appointmentResult.rows||[];
    const ownList=()=>epoch===listEpoch;
    const {byId,failed:summaryFailed}=await summaries;
    if(!ownList())return;
    const projection=(snapshot,attentionRows,followupRows)=>{
      const progress=new Map(snapshot.progress.map(p=>[p.inquiry_id,p]));
      const prior=new Map(cases.map(c=>[c.id,c]));
      const savedAttention=new Map(attentionRows.status==='fulfilled'?attentionRows.value.map(a=>[a.inquiry_id,a]):[]);
      const savedFollowups=new Map(followupRows.status==='fulfilled'&&Array.isArray(followupRows.value)?followupRows.value.map(a=>[a.inquiry_id,a]):[]);
      const followupsAvailable=followupRows.status==='fulfilled'&&Array.isArray(followupRows.value);
      return snapshot.cases.map(c=>({...c,progress:progress.get(c.id)||null,attention:savedAttention.get(c.id)||(attentionRows.status==='fulfilled'?null:prior.get(c.id)?.attention)||null,
        attentionLoaded:attentionRows.status==='fulfilled',closedFollowup:followupsAvailable?savedFollowups.get(c.id)||null:prior.get(c.id)?.closedFollowup?{...prior.get(c.id).closedFollowup,unverified:true}:null,
        commercialSummary:byId.get(c.id)||null,paymentSummaryFailed:summaryFailed||(c.case_type==='PA_EVENT'&&!byId.has(c.id))}));
    };
    attentionError=att.status==='rejected'?att.reason:null;
    const caseNotice=$('manual-intake-status');
    if(followups.status!=='fulfilled'||!Array.isArray(followups.value))caseNotice.textContent='完了後の顧客対応を取得できませんでした。更新して再確認してください。';
    cases=projection(list.value,att,followups);
    if(startupTiming)startupTiming.renderStart=Math.round(performance.now());
    listLoading=false;updateFilters();renderList();render();
    if(startupTiming){
      const nav=performance.getEntriesByType('navigation')[0];
      startupTiming.document=Math.round(nav?.responseEnd||0);
      startupTiming.api=performance.getEntriesByType('resource').flatMap(entry=>{
        const url=new URL(entry.name);
        const route=url.searchParams.get('path');
        const name=['/data/cases','/data/attention','/data/closed-followups'].includes(route)&&url.pathname==='/api/pa-workspace-read'
          ?route:url.pathname==='/api/pa-mail'&&url.searchParams.get('view')==='summary'?'summary':null;
        return name?[{name,ms:Math.round(entry.duration),server:entry.serverTiming.map(({name,duration})=>[name,duration])}]:[];
      });
      startupTiming.operable=Math.round(performance.now());
      $('workspace').dataset.startupTiming=JSON.stringify(startupTiming);
    }
    const initialRequested=openCaseId||new URL(location.href).searchParams.get('case');
    const restored=window.history.state?.caseDeskRestoredSelection||performance.getEntriesByType('navigation')[0]?.type==='reload';
    if(initialRequested&&cases.some(c=>c.id===initialRequested)&&
      (openCaseId||!restored||visibleCases().some(c=>c.id===initialRequested)))void selectCase(initialRequested,{restoreTab:!openCaseId});
    const closedIds=list.value.cases.filter(c=>c.recontact_closed_at&&c.status==='closed').map(c=>c.id);
    if(passiveMail||skipRecontact||!closedIds.length)return;
    let failed=false;
    for(let offset=0;offset<closedIds.length&&ownList();offset+=4){
      try{
        const {result}=await authenticatedMailRequest({action:'sync_recontact',case_ids:closedIds.slice(offset,offset+4)},ownList,
          {timeout:65000,caseBound:false,track:listSyncRequests});
        failed ||= !Array.isArray(result?.failed)||result.failed.length>0;
      }catch{failed=true;break;}
    }
    if(!ownList())return;
    [list,att,followups]=await Promise.allSettled([api('/data/cases',{track:listSyncRequests}),api('/data/attention',{track:listSyncRequests}),api('/data/closed-followups',{track:listSyncRequests})]);
    if(!ownList())return;
    if(list.status!=='fulfilled')throw list.reason;
    if(failed)caseNotice.textContent='対応終了案件の再連絡を一部確認できませんでした。案件一覧から再取得できます。';
    else caseNotice.textContent='';
    const map=new Map(list.value.progress.map(p=>[p.inquiry_id,p]));
    attentionError=att.status==='rejected'?att.reason:null;
    const attentionMap=new Map(att.status==='fulfilled'?att.value.map(a=>[a.inquiry_id,a]):[]);
    const followupMap=new Map(followups.status==='fulfilled'&&Array.isArray(followups.value)?followups.value.map(a=>[a.inquiry_id,a]):[]);
    if(followups.status!=='fulfilled'||!Array.isArray(followups.value))caseNotice.textContent+=(caseNotice.textContent?' ':'')+'完了後の顧客対応を取得できませんでした。更新して再確認してください。';
    let selectedBeforeUpdate=current(),autoSelect=null;
    const latestSelected=selectedBeforeUpdate&&list.value.cases.find(c=>c.id===selectedBeforeUpdate.id);
    if(selectedBeforeUpdate&&(!latestSelected||latestSelected.revision!==selectedBeforeUpdate.revision
      ||JSON.stringify(map.get(selectedBeforeUpdate.id)||null)!==JSON.stringify(selectedBeforeUpdate.progress||null))){
      const editing=Boolean(document.querySelector('dialog[open]')||appointmentEditor||detail.intakeComposer||replyState?.get().open||
        central.querySelector('input:not([type="hidden"]):not([disabled]),textarea:not([disabled]),[contenteditable="true"]'));
      if(!editing&&latestSelected){
        autoSelect=selectedBeforeUpdate.id;++selectionEpoch;abortRequests();clearDetail();selected=null;selectedBeforeUpdate=null;
      }else{
        caseReadConflict={id:selectedBeforeUpdate.id,priorNotice:caseNotice.textContent,latest:latestSelected?{...latestSelected,progress:map.get(latestSelected.id)||null,
          attention:attentionMap.get(latestSelected.id)||null,attentionLoaded:att.status==='fulfilled'}:null};
        caseNotice.textContent+=(caseNotice.textContent?' ':'')+'選択中の案件が別の操作で更新されました。入力内容を保持しています。最新情報を確認してください。';
        const view=document.createElement('button');view.type='button';view.dataset.caseConflictView='true';view.textContent='最新情報を確認';view.addEventListener('click',showCaseConflictLatest);caseNotice.append(' ',view);
        const dialog=document.querySelector('dialog[open], .pa-order-editor');
        if(dialog&&!dialog.querySelector('[data-case-conflict]')){
          const notice=document.createElement('p');notice.dataset.caseConflict='true';notice.setAttribute('role','alert');
          notice.textContent='別の操作で更新されました。入力内容は保持されます。保存を停止しています。';
          const dialogView=view.cloneNode(true);dialogView.addEventListener('click',showCaseConflictLatest);notice.append(' ',dialogView);dialog.prepend(notice);
        }
      }
    }
    cases=projection(list.value,att,followups).map(row=>selectedBeforeUpdate?.id===row.id
      ? {...row,...selectedBeforeUpdate,attention:row.attention,attentionLoaded:row.attentionLoaded,closedFollowup:row.closedFollowup}
      : row);
    if(selectedBeforeUpdate&&!cases.some(c=>c.id===selectedBeforeUpdate.id))cases.push(selectedBeforeUpdate);
    cases=cases.map(row=>row.id===selected&&detail.deskCommercial
      ? {...row,commercialSummary:detail.deskCommercial.value?.summary||row.commercialSummary,paymentSummaryFailed:row.paymentSummaryFailed&&!detail.deskCommercial.value?.summary}
      : row);
    listLoading=false;updateFilters();renderList();if(!selected)render();const requested=autoSelect||openCaseId;if(!selected&&requested&&cases.some(c=>c.id===requested))await selectCase(requested,{restoreTab:!openCaseId});
  }catch(error){if(epoch!==listEpoch)return;if(!listLoading){$('manual-intake-status').textContent='同期後の再取得に失敗しました。保存済みの一覧を表示しています。更新して再確認してください。';return;}listLoading=false;cases=[];listError=error;renderList();render();}
  finally{if(epoch===listEpoch)$('refresh-cases').disabled=false;}
}
function showMobileOrderWorkspace(){
  if(matchMedia('(max-width: 760px)').matches)
    $('detail-card').scrollIntoView({block:'start'});
}
function setTab(name){
  if(name==='formal')name='estimate';
  if(!CASE_TABS.has(name)||!current())return;
  const changed=tab!==name;
  if(changed)for(const map of [commercialCompletions,intakeCompletions]){
    const entry=map.get(selected);
    if(entry)entry.dismissed=true;
  }
  if(changed&&tab==='conversation'){detail.intakeComposer?.cancelPreview();replyState.returnToEdit();}
  if(changed){htmlView.close();caseBasicsEditor.close();scheduleLinkEditor.close();detail.scheduleMailController?.abort();}
  if(changed&&detail.commercialPanel){detail.commercialPanel.controller.abort();delete detail.commercialPanel;}
  const loadCommercial=changed&&(name==='estimate'&&supportsOrder(current())||name==='invoice'&&current().case_type==='PA_EVENT');
  if(loadCommercial&&detail.deskCommercial?.state!=='loading')delete detail.deskCommercial;
  resetPrivacy();tab=name;persistCaseView();render();central.scrollTop=0;
  if(changed&&name==='estimate')showMobileOrderWorkspace();
  if(loadCommercial)void loadDeskCommercial(selected,selectionEpoch).catch(()=>{});
  if(name==='conversation'&&changed){void syncSelectedMail();void loadCommercialMailHistory(selected,selectionEpoch);}
  if(changed&&['documents','history'].includes(name))void loadDeskCommercial(selected,selectionEpoch).catch(()=>{});
  if(name==='conversation'&&!detail.mailCandidates)discoverMail();
}
function openDrawer(){
  resetPrivacy();$('feature-search').value='';renderFeatures();
  $('drawer-wrap').showModal();
  if(featureLoad==='idle')void loadFeatures();
}
function renderFeatures(){
  const summary=$('feature-summary'),list=$('feature-list');
  if(featureLoad!=='ready'){
    const failed=featureLoad==='error';
    summary.textContent=failed?'機能一覧を取得できませんでした。':'機能一覧を取得中…';
    list.replaceChildren();
    if(failed){
      const retry=document.createElement('button');
      retry.type='button';retry.className='lightbtn';retry.textContent='機能一覧を再取得';
      retry.onclick=()=>{$('feature-search').focus();void loadFeatures();};
      list.append(retry);
    }
    return;
  }
  const q=$('feature-search').value.toLocaleLowerCase('ja'),place=$('feature-place').value,status=$('feature-status').value;
  const shown=features.filter(f=>(!q||(f.id+' '+f.name+' '+f.scope).toLocaleLowerCase('ja').includes(q))&&(!place||f.place===place)&&(!status||f.status===status));
  summary.textContent=`表示 ${shown.length}件 / 全 ${features.length}件`;
  list.innerHTML=shown.map(f=>`<div class="feature"><span class="fid">${escape(f.id)}</span><span><strong>${escape(f.name)}</strong><small>${escape(f.place)} / <span class="features-status ${f.status==='新UIから利用可能'?'available':f.status==='認証・ACL未解決'?'acl':f.status==='内部機能'?'internal':''}">${escape(f.status)}</span></small><div class="feature-detail">${escape(f.scope)}</div></span><button data-feature="${escape(f.id)}">対応を見る ›</button></div>`).join('');
}
async function loadFeatures(){
  featureLoad='loading';$('feature-count').textContent='…';
  if($('drawer-wrap').open)renderFeatures();
  try{
    const response=await fetch('/pa-ui/features.json',{cache:'no-store'});
    if(!response.ok)throw Error('feature_catalog_unavailable');
    const rows=await response.json();
    if(!Array.isArray(rows))throw Error('feature_catalog_invalid');
    features=rows;
    options($('feature-place'),[...new Set(rows.map(f=>f.place))].sort().map(p=>[p,p]),'全配置');
    featureLoad='ready';$('feature-count').textContent=String(rows.length);
  }catch{
    featureLoad='error';$('feature-count').textContent='未取得';
  }
  if($('drawer-wrap').open)renderFeatures();
}
function featureJump(id){
  const f=features.find(x=>x.id===id);
  if(!f)return;
  $('drawer-wrap').close();
  const hasDeskControl=f.status==='新UIから利用可能'&&f.current_control;
  // Opening the guide for the conversation must not trigger its automatic sync.
  if(hasDeskControl&&current()&&f.target&&f.target!==tab&&f.target!=='conversation')setTab(f.target);
  const entry=hasDeskControl
    ?`<p><strong>CASE DESKの操作場所</strong><br>${escape(f.current_control)}</p>`
    :'';
  openInfo(f.id+' '+f.name,entry+`<p>${escape(f.status)} / ${escape(f.scope)}</p><p class="hint">既存source：${escape(f.source)}<br>既存経路：${escape(f.api)}<br>機能実証：${escape(f.validation)}</p>`);
}
function openInfo(title,html){
  resetPrivacy();$('modal-title').textContent=title;$('modal-content').innerHTML=html;
  if(!$('modal-wrap').open)$('modal-wrap').showModal();
  $('modal-close-top').focus();
}
let globalViewRevision=0;
function openManagement(){
  ++globalViewRevision;
  openInfo('全案件・管理',`<div class="inlinebtns"><button type="button" class="action quiet" data-global-view="mail">すべての受信メール</button><button type="button" class="action quiet" data-global-view="materials">すべての資料</button></div><p class="hint">案件をまたいで確認し、対象案件の画面へ移動します。</p><div class="inlinebtns"><button type="button" class="action quiet" data-management-legacy>未紐付けメール・削除した案件を既存管理画面で開く</button></div><p class="hint">未紐付けメールとゴミ箱は、開いた画面で選択してください。</p>`);
}
async function showGlobalView(kind){
  const epoch=authEpoch,version=++globalViewRevision;
  openInfo(kind==='mail'?'すべての受信メール':'すべての資料','<p role="status" id="global-view-status">案件ごとの保存済み情報を取得しています…</p><div id="global-view-list"></div>');
  const currentView=()=>version===globalViewRevision&&epoch===authEpoch&&Boolean(session)&&$('modal-wrap').open;
  try{
    const result=await api(kind==='mail'?'/data/global-mail':'/data/global-materials');
    if(!currentView())return;
    const status=$('global-view-status'),list=$('global-view-list');
    status.textContent=`${result.case_count}案件の保存済み情報／${result.entries.length}件${result.complete?'':'／一部取得できませんでした（'+result.failures.length+'箇所）'}`;
    if(!result.entries.length){const p=document.createElement('p');p.textContent=result.complete?'保存済みの該当情報はありません。':'取得できた範囲に該当情報はありません。';list.append(p);}
    for(const item of result.entries){
      const row=document.createElement('article'),title=document.createElement('strong'),meta=document.createElement('p'),go=document.createElement('button');
      row.className='record';title.textContent=kind==='mail'?(item.subject||'件名未提供'):(item.name||'資料名未取得');
      meta.textContent=[item.case_name,item.inquiry_number,item.occurred_at||'日時未取得',kind==='mail'?item.from:''].filter(Boolean).join(' / ');
      go.type='button';go.className='action quiet';go.dataset.globalCase=item.case_id;go.dataset.globalTab=kind==='mail'?'conversation':'documents';go.textContent=kind==='mail'?'案件のやり取りを開く':'案件の資料を開く';
      row.append(title,meta,go);list.append(row);
    }
    if(result.failures.length){const heading=document.createElement('h3');heading.textContent='取得できなかった情報';list.append(heading);
      for(const failure of result.failures){const p=document.createElement('p');p.textContent=`${failure.case_name}：${{mail:'受信メール',mail_attachments:'メール添付',commercial_documents:'商務原本',portal_materials:'ポータル資料'}[failure.source]||'資料'}を取得できませんでした。`;list.append(p);}}
  }catch{if(currentView())$('global-view-status').textContent='横断情報を取得できませんでした。案件ごとの情報を確認してください。';}
}
function signOut(callAuth=true){
  caseReadConflict=null;
  ++authEpoch;++selectionEpoch;++listEpoch;
  session=null;cases=[];selected=null;caseLoad=null;listError=null;attentionError=null;listLoading=false;
  appointments=[];appointmentError=null;appointmentEditor=null;pendingAppointmentDate=null;preferredAppointmentDate=null;appointmentLocked=false;
  manualIntake.close();$('drawer-wrap').close();$('manual-intake-status').textContent='';
  for(const controller of replyRequests)controller.abort();replyRequests.clear();
  for(const controller of mailSyncRequests)controller.abort();mailSyncRequests.clear();
  mailDrafts.forgetFiles();
  abortRequests();abortRequests(commercialListRequests);abortRequests(listSyncRequests);caseMailSync?.clear();commercialCompletions.clear();intakeCompletions.clear();clearDetail();replyState?.clearAuth();
  $('modal-content').replaceChildren();$('modal-title').textContent='';
  resetCaseFilters();updateFilters();renderList();render();
  $('workspace').hidden=true;$('login-screen').hidden=false;$('sign-out').hidden=true;
  $('login-form').reset();$('login-status').textContent=callAuth?'ログアウト処理中…':'セッションまたは管理者権限を確認できません。再認証してください。';
  if(callAuth)workspaceAuth.logout().then(()=>{
    if(!session)$('login-status').textContent='ログアウトしました。';
  }).catch(()=>{
    if(!session)$('login-status').textContent='ログアウトを完了できませんでした。通信状態を確認して再実行してください。';
  });
}
async function showWorkspace(next,epoch,authSignal,startupTiming){
  if(epoch!==authEpoch||!next?.access_token)return;
  if(authSignal!==lastAuthSignal&&lastAuthSignal?.userId!==next.user?.id){signOut(false);return;}
  session=next;
  $('login-screen').hidden=true;$('workspace').hidden=false;$('sign-out').hidden=false;
  await refresh({startupTiming});
}

const extra=document.createElement('div');extra.className='search-extra';extra.innerHTML='<select id="type-filter" aria-label="案件種別"><option value="">すべての種別</option></select><select id="status-filter" aria-label="案件状態"><option value="">すべての状態</option></select><select id="year-filter" aria-label="開催年"><option value="">すべての年</option></select><select id="step-filter" aria-label="工程"><option value="">すべての工程</option></select>';
$('advanced-filters').append(extra);
const filterIds=['order','filter','type-filter','status-filter','year-filter','step-filter'];
function updateFilterSummary(){
  const labels=filterIds.filter(id=>$(id).value!==({order:'event',filter:'active'}[id]||'')).map(id=>$(id).selectedOptions[0]?.textContent||'');
  $('filter-summary').textContent=labels.length?'適用中: '+labels.join(' / '):'表示対象: 進行中';
}
function toggleFilters(open){$('advanced-filters').hidden=!open;$('toggle-filters').setAttribute('aria-expanded',String(open));$('toggle-filters').textContent=open?'詳細条件 ▲':'詳細条件 ▼';}
$('toggle-filters').onclick=()=>toggleFilters($('advanced-filters').hidden);
$('case-summary').onclick=()=>{if(listError||!cases.length)return;$('filter').value='action';toggleFilters(true);renderList();};
function resetCaseFilters(){for(const id of filterIds)$(id).value=({order:'event',filter:'active'}[id]||'');$('search').value='';}
const reset=document.createElement('button');reset.className='lightbtn';reset.textContent='条件をリセット';reset.onclick=()=>{resetCaseFilters();renderList();};
const close=document.createElement('button');close.className='lightbtn';close.textContent='詳細条件を閉じる ▲';close.onclick=()=>{toggleFilters(false);$('toggle-filters').focus();};
$('advanced-filters').append(reset,close);
for(const id of filterIds){const label=document.createElement('label');label.textContent=({order:'並び順',filter:'表示対象','type-filter':'案件種別','status-filter':'案件状態','year-filter':'開催年','step-filter':'工程'})[id];$(id).before(label);label.append($(id));}
const featureStatus=document.createElement('select');featureStatus.id='feature-status';featureStatus.setAttribute('aria-label','機能対応区分');featureStatus.append(new Option('全対応区分',''));for(const s of ['新UIから利用可能','現時点で無効','認証・ACL未解決','内部機能'])featureStatus.append(new Option(s,s));document.querySelector('.drawer-filters').append(featureStatus);
$('feature-summary').setAttribute('role','status');
$('login-form').addEventListener('submit',async e=>{
  e.preventDefault();const form=e.currentTarget,submit=form.querySelector('button'),data=new FormData(form);submit.disabled=true;$('login-status').textContent='既存Auth・管理者ACLを確認中…';
  const epoch=++authEpoch,authSignal=lastAuthSignal;
  try{
    const authenticated=await workspaceAuth.login(String(data.get('email')),String(data.get('password')));
    if(epoch!==authEpoch)return;
    form.reset();await showWorkspace(authenticated,epoch,authSignal);
  }catch{if(epoch===authEpoch){$('login-status').textContent='ログインできません。既存管理者認証・閲覧権限を確認してください。';form.elements.password.value='';}}
  finally{submit.disabled=false;}
});
document.addEventListener('click',e=>{
  if(e.target.closest('[data-appointment-new]')){if(appointmentBusy||appointmentLocked)return;appointmentEditor={appointment_date:pendingAppointmentDate||preferredAppointmentDate||''};pendingAppointmentDate=null;render();return;}
  if(e.target.closest('[data-appointment-cancel]')){if(appointmentBusy)return;appointmentEditor=null;pendingAppointmentDate=null;render();return;}
  const appointmentEdit=e.target.closest('[data-appointment-edit]');
  if(appointmentEdit&&!passiveMail){if(appointmentBusy||appointmentLocked)return;const row=appointments.find(item=>item.id===appointmentEdit.dataset.appointmentEdit&&item.inquiry_id===selected);if(row){appointmentEditor={...row};render();}return;}
  const appointmentDelete=e.target.closest('[data-appointment-delete]');
  if(appointmentDelete&&!passiveMail){
    if(appointmentBusy||appointmentLocked)return;
    const row=appointments.find(item=>item.id===appointmentDelete.dataset.appointmentDelete&&item.inquiry_id===selected);
    if(!row)return;
    if(appointmentDelete.dataset.confirm!=='true'){appointmentDelete.dataset.confirm='true';appointmentDelete.textContent='この予定を削除する';return;}
    const id=selected,epoch=selectionEpoch,ownerId=session?.user?.id;
    const stillCurrent=()=>selected===id&&selectionEpoch===epoch&&session?.user?.id===ownerId;
    appointmentBusy=true;appointmentDelete.disabled=true;
    void integration.deleteAppointment({ownerId,stillCurrent,caseId:id,appointment:row}).then(()=>{
      if(session?.user?.id!==ownerId)return;
      appointmentBusy=false;if(appointmentEditor?.id===row.id)appointmentEditor=null;appointments=appointments.filter(item=>item.id!==row.id);renderList();if(stillCurrent())render();
    }).catch(()=>{appointmentLocked=true;if(stillCurrent())appointmentDelete.textContent='削除結果を更新して確認してください';}).finally(()=>{appointmentBusy=false;});
    return;
  }
  if(e.target.closest('[data-action="case-basics"]')){openCaseBasics();return;}
  if(e.target.closest('[data-action="case-memo"]')){openCaseBasics(true);return;}
  if(e.target.closest('[data-action="schedule-issue"]')){openScheduleLink('issue');return;}
  if(e.target.closest('[data-action="schedule-revoke"]')){openScheduleLink('revoke');return;}
  const scheduleSend=e.target.closest('[data-action^="schedule-send-"]');
  if(scheduleSend){void openScheduleMail(scheduleSend.dataset.action.slice('schedule-send-'.length));return;}
  const archived=e.target.closest('[data-archive-offer]');
  if(archived){
    const offer=commercialFacts()?.offers?.find(row=>row.id===archived.dataset.archiveOffer&&row.inquiry_id===selected);
    if(offer)void openArchivedDocument(offer,archived.dataset.copy);
    return;
  }
  const sentMail=e.target.closest('[data-sent-commercial]');
  if(sentMail){
    const job=detail.deskCommercial?.value?.outbox?.find(row=>row.id===sentMail.dataset.sentCommercial&&row.inquiry_id===selected&&row.state==='sent');
    if(job)void showSavedSentCommercial(job);
    return;
  }
  if(e.target.closest('[data-commercial-recheck]')){void refreshCommercialDelivery(selected);return;}
  if(e.target.closest('[data-intake-recheck]')){void refreshIntakeDelivery(selected);return;}
  const intakeRepair=e.target.closest('[data-intake-repair]:not(:disabled)');
  if(intakeRepair){void repairIntakeHistory(intakeRepair.dataset.intakeRepair);return;}
  const intakeDownload=e.target.closest('[data-intake-download]:not(:disabled)');
  if(intakeDownload){void downloadIntakeAttachment(intakeDownload);return;}
  if(e.target.closest('[data-form-reply]:not(:disabled)')){
    const option=formReplyOption(current());
    const notice=$('form-reply-editing');
    if(replyState.get().open){
      if(notice){notice.textContent='編集中の返信を閉じてから、お問い合わせ受付の返信を開いてください。';notice.hidden=false;}
      return;
    }
    if(notice)notice.hidden=true;
    if(option.first)openIntakeComposer();
    if(option.source){
      void replyState.open(option.source,{formRecipient:option.recipient,deliveryId:option.deliveryId}).catch(()=>{});
      $('reply-composer-host')?.scrollIntoView({block:'start'});
    }
    return;
  }
  const historyHtml=e.target.closest('[data-history-mail-html]');
  if(historyHtml){void openHistoryMailHtml(historyHtml);return;}
  const intakeLink=e.target.closest('[data-action="link-intake-follow-up"]');
  if(intakeLink){if(!intakeLink.disabled)void syncSelectedMail({retryIntake:true});return;}
  const reply=e.target.closest('[data-reply-message],[data-reply-latest]');
  if(reply&&!reply.disabled&&!passiveMail){
    const rows=replyableMessages(),row=reply.dataset.replyMessage?rows.find(r=>r.gmail_message_id===reply.dataset.replyMessage):rows[0];
    if(row){void replyState.open(row).catch(()=>{});$('reply-composer-host')?.scrollIntoView({block:'start'});}return;
  }
  const globalView=e.target.closest('[data-global-view]');if(globalView){void showGlobalView(globalView.dataset.globalView);return;}
  const globalCase=e.target.closest('[data-global-case]');if(globalCase){const id=globalCase.dataset.globalCase,target=globalCase.dataset.globalTab,owner=session?.user?.id;closeInfo();void selectCase(id).then(()=>{if(selected===id&&session?.user?.id===owner)setTab(target);});return;}
  if(e.target.closest('[data-management-legacy]')){if(!passiveMail){closeInfo();window.open('/pa-admin-legacy.html','_blank','noopener,noreferrer');}return;}
  if(e.target.closest('[data-legacy]')){openLegacy();return;}
  const c=e.target.closest('[data-case]');if(c){selectCase(c.dataset.case);return;}
  const t=e.target.closest('[data-tab]');if(t){setTab(t.dataset.tab);return;}
  const feature=e.target.closest('[data-feature]');if(feature){featureJump(feature.dataset.feature);return;}
  const a=e.target.closest('[data-action]');if(a&&!a.disabled){if(a.dataset.action==='mark-read'){void markSelectedMailHandled();return;}if(a.dataset.action==='resolve-closed-reply'){void resolveSelectedClosedReply();return;}if(a.dataset.action==='mail-sync'){void syncSelectedMail();return;}if(a.dataset.action==='mail-live'){checkLiveMail();return;}if(a.dataset.action==='mail-link'){threadLink.show();return;}if(a.dataset.action==='commercial-actions'){void openDeskCommercial();return;}setTab(a.dataset.action);return;}
  const top=e.target.closest('[data-top]');if(top){if(top.dataset.top==='management')openManagement();else setTab('overview');}
});
document.addEventListener('change',e=>{
  if(e.target.closest('#appointment-form')&&appointmentEditor&&e.target.name)appointmentEditor[e.target.name]=e.target.value;
  if(e.target.id!=='appointment-case-choice'||!e.target.value)return;
  const id=e.target.value,day=pendingAppointmentDate,epoch=selectionEpoch+1;
  void selectCase(id).then(()=>{if(selected!==id||selectionEpoch!==epoch)return;appointmentEditor={appointment_date:day};pendingAppointmentDate=null;setTab('schedule');});
});
document.addEventListener('input',e=>{
  if(e.target.closest('#appointment-form')&&appointmentEditor&&e.target.name)appointmentEditor[e.target.name]=e.target.value;
});
document.addEventListener('submit',e=>{
  if(e.target.id!=='appointment-form')return;
  e.preventDefault();
  if(appointmentBusy||appointmentLocked)return;
  const form=e.target,values=new FormData(form),id=selected,epoch=selectionEpoch,ownerId=session?.user?.id;
  const caseId=appointmentEditor?.id?id:String(values.get('case_id')||'');
  const previous=appointmentEditor?.id?appointments.find(item=>item.id===appointmentEditor.id&&item.inquiry_id===id):null;
  if(!caseId||appointmentEditor?.id&&!previous)return;
  const stillCurrent=()=>selected===id&&selectionEpoch===epoch&&session?.user?.id===ownerId;
  const clocks=Array.from(form.querySelectorAll('[data-desk-clock]'));
  if(!clocks.every(validateClock)){form.reportValidity();return;}
  for(const input of clocks)values.set(input.name,input.value);
  const appointment=Object.fromEntries(['title','appointment_date','start_time','end_time','location','memo'].map(key=>[key,String(values.get(key)||'').trim()]));
  const submit=form.querySelector('[type="submit"]'),status=form.querySelector('#appointment-status');
  if(appointment.start_time&&appointment.end_time&&appointment.end_time<appointment.start_time){status.textContent='終了時間は開始時間以降にしてください。';return;}
  appointmentBusy=true;submit.disabled=true;
  void integration.saveAppointment({ownerId,stillCurrent,caseId,appointment,previous}).then(saved=>{
    if(session?.user?.id!==ownerId)return;
    appointmentBusy=false;
    appointments=appointments.filter(item=>item.id!==saved.id).concat(saved).sort((a,b)=>a.appointment_date.localeCompare(b.appointment_date)||compareAppointmentTimes(a,b));
    if(!stillCurrent()){renderList();return;}
    appointmentEditor=null;pendingAppointmentDate=null;
    if(caseId!==id){const nextEpoch=selectionEpoch+1;void selectCase(caseId).then(()=>{if(selected===caseId&&selectionEpoch===nextEpoch)setTab('schedule');});}else{renderList();render();}
  }).catch(()=>{appointmentLocked=true;if(stillCurrent())status.textContent='保存結果を更新して確認してください。';}).finally(()=>{appointmentBusy=false;});
});
for(const id of ['search','order','filter','type-filter','status-filter','year-filter','step-filter'])$(id).addEventListener(id==='search'?'input':'change',()=>{resetPrivacy();renderList();});
$('refresh-cases').onclick=refresh;$('sign-out').onclick=signOut;$('open-schedule').onclick=()=>setTab('schedule');$('open-portal').onclick=()=>resetPrivacy();
$('new-case').onclick=()=>{
  const ownerId=session?.user?.id;
  if(passiveMail||!ownerId)return;
  $('manual-intake-status').textContent='';
  const stillCurrent=()=>session?.user?.id===ownerId;
  manualIntake.open({ownerId,stillCurrent,
    request:async input=>{
      const {requestManualIntake}=await import('./integration.mjs');
      return requestManualIntake(input);
    },
    onSaved:async row=>{
      if(!stillCurrent())return;
      const status=$('manual-intake-status');
      status.textContent='問い合わせを登録しました。 '+row.inquiry_number;
      const epoch=listEpoch+1;
      await refresh({openCaseId:row.id});
      if(stillCurrent()&&listEpoch===epoch&&!cases.some(c=>c.id===row.id)){
        status.textContent+=' 案件一覧を再取得してください。';
      }
    }
  });
};
$('open-more').onclick=()=>openInfo('その他の管理機能',`<div class="inlinebtns">${canCloseForRecontact(current())?'<button class="action quiet" id="case-recontact-close">対応終了（再連絡で再開）</button>':''}</div>`+
  (passiveMail?'':button('既存の業務操作を開く','','quiet',true)+'<p class="hint">更新・送信・発行は既存画面で内容を確認して操作してください。</p>'));
function canCloseForRecontact(c){
  return !passiveMail&&session&&c&&!isClosedCase(c)&&Number.isSafeInteger(c.revision)
    &&c.schedule_state==='unconfirmed'&&!c.schedule_result_kind
    &&!['on_hold','schedule_confirmed'].includes(c.status)&&!c.progress?.is_on_hold
    &&!c.progress?.booking_confirmed_on&&!c.progress?.formal_contract_id&&!(c.progress?.current_step>=9);
}
function confirmCloseForRecontact(){
  const c=current(),epoch=selectionEpoch;
  if(!canCloseForRecontact(c))return;
  openInfo('対応終了（再連絡で再開）',`<p>${tx(c.inquiry_number)} を「完了・見送り」に移します。顧客から新しい返信が届くと、同じ案件が進行中に戻ります。</p>
    <button type="button" class="action" id="confirm-recontact-close">対応を終了する</button><p id="recontact-close-status" role="status"></p>`);
  const control=$('confirm-recontact-close'),notice=$('recontact-close-status');
  const same=()=>selected===c.id&&selectionEpoch===epoch&&$('modal-wrap').open&&control.isConnected;
  control.onclick=async()=>{
    if(!same()||control.disabled)return;
    control.disabled=true;
    notice.textContent='顧客からの最新返信を確認しています…';
    let outcome;
    try{
      ({result:outcome}=await authenticatedMailRequest({action:'close_for_recontact',inquiry_id:c.id,revision:c.revision},same,{timeout:65000}));
    }catch(error){
      if(!same())return;
      const reasons={recontact_new_reply:'未確認の顧客返信があるため、対応終了にできません。',recontact_not_eligible:'現在の案件状態では対応終了にできません。',recontact_commitment_exists:'予約・正式受注・請求・入金に関する記録があるため、対応終了にできません。'};
      if(reasons[error.message]){notice.textContent=reasons[error.message];return;}
    }
    if(!same())return;
    closeInfo();
    await refresh({openCaseId:c.id,skipRecontact:true});
    const saved=cases.find(row=>row.id===c.id);
    if(saved?.status==='closed'&&saved.recontact_closed_at
       &&(!outcome||outcome.revision===saved.revision)){
      $('manual-intake-status').textContent='対応を終了しました。「完了・見送り」で履歴を確認できます。';
    }else $('manual-intake-status').textContent='対応終了を確認できませんでした。最新の案件状態を確認してください。';
  };
}
document.addEventListener('click',e=>{if(e.target.closest('#case-recontact-close'))confirmCloseForRecontact();});
$('features-trigger').onclick=openDrawer;$('feature-search').oninput=renderFeatures;$('feature-place').onchange=renderFeatures;$('feature-status').onchange=renderFeatures;
$('drawer-close').onclick=()=>$('drawer-wrap').close();
function closeInfo(){threadLink?.reset();$('modal-wrap').close();resetPrivacy();}
$('modal-close').onclick=closeInfo;$('modal-close-top').onclick=closeInfo;
$('modal-wrap').addEventListener('cancel',event=>{event.preventDefault();closeInfo();});
window.addEventListener('pagehide',()=>signOut(false));
threadLink=createThreadLink({readOnly:passiveMail,read:api,open:openInfo,close:closeInfo,candidates:()=>getRows('mailCandidates'),current:()=>current()?{id:selected,name:current().event_name||current().inquiry_number,epoch:selectionEpoch}:null,
  refresh:async()=>{const epoch=selectionEpoch,id=selected;await loadSurface('links','/data/case/'+id+'/links',epoch);if(epoch===selectionEpoch&&id===selected)await checkLiveMail();},
  write:async (input,beginDispatch)=>{
    if(passiveMail)throw new ReadFailure('mail_readonly',403);
    const owner=session?.user?.id;
    if(!owner||input.action!=='manual_link')throw new ReadFailure('login_required',401);
    const sameContext=()=>owner===session?.user?.id&&input.inquiry_id===selected&&tab==='conversation';
    if(!sameContext())throw new ReadFailure('case_changed',409);
    const epoch=authEpoch,fresh=await workspaceAuth.current().catch(()=>null);
    if(!acceptActiveSession(fresh,epoch))throw new ReadFailure('login_required',401);
    if(!sameContext()||!beginDispatch())throw new ReadFailure('case_changed',409);
    const response=await fetch('/api/pa-gmail',{method:'POST',cache:'no-store',headers:{authorization:'Bearer '+fresh.access_token,'Content-Type':'application/json'},body:JSON.stringify(input)});
    const data=await response.json();if(!response.ok||data.ok!==true)throw new ReadFailure(data.code||'write_outcome_unknown',response.status);return data.result;
  }});
// The regular authenticated reply API is the only write transport here.
async function authenticatedMailRequest(input,isCurrent,{track=requests,timeout=25000,endpoint='/api/pa-gmail',caseBound=true}={}){
  const beforeDispatch=code=>Object.assign(Error(code),{beforeDispatch:true});
  if(passiveMail)throw beforeDispatch('mail_readonly');
  const owner=session?.user?.id;
  if(!owner||(caseBound&&input.inquiry_id!==selected)||!isCurrent())throw beforeDispatch('login_required');
  const epoch=authEpoch,fresh=await workspaceAuth.restore().catch(()=>null);
  if(!acceptActiveSession(fresh,epoch))throw beforeDispatch('login_required');
  if((caseBound&&input.inquiry_id!==selected)||!isCurrent())throw beforeDispatch('case_changed');
  const controller=new AbortController();track.add(controller);
  const timer=setTimeout(()=>controller.abort(),timeout);
  try{
    const response=await fetch(endpoint,{method:'POST',cache:'no-store',headers:{authorization:'Bearer '+fresh.access_token,'Content-Type':'application/json'},body:JSON.stringify(input),signal:controller.signal});
    const data=await response.json();
    if(epoch===authEpoch&&session?.access_token===fresh.access_token&&requiresReauthentication(data.code,response.status))signOut(false);
    if(!response.ok||data.ok!==true&&!(endpoint==='/api/pa-mail'&&data.delivery)){
      const error=Error(data.code||'reply_request_failed');
      error.beforeDispatch=response.status===401&&data.code==='not_authorized'
        ||input.action==='send_confirmed_reply'&&(data.delivery_attempt==='not_started'||data.code==='invalid_action')
        ||input.action==='send_content_hearing_confirmed'&&response.status===429&&data.code==='rate_limited';
      throw error;
    }
    return data;
  }finally{clearTimeout(timer);track.delete(controller);}
}
async function replyRequest(input,isCurrent){
  if(!passiveMail)return authenticatedMailRequest(input,isCurrent,{track:replyRequests,timeout:input.action==='send_confirmed_reply'?65000:25000});
  if(input.action!=='reply_context'||!input.reply_source_delivery_id||input.inquiry_id!==selected||!isCurrent())throw Error('mail_readonly');
  return api('/data/mail-intake-reply/'+encodeURIComponent(input.inquiry_id)+'/'+encodeURIComponent(input.reply_source_delivery_id),{track:replyRequests});
}
let attemptStorage;
try{attemptStorage=sessionStorage;}catch{attemptStorage={getItem(){throw Error('send_lock_unavailable');},setItem(){throw Error('send_lock_unavailable');}};}
const mailDrafts=createMailDraftStore(attemptStorage);
const intakeAttempts=createAttemptStore(attemptStorage,'paui-intake-follow-up-attempts-v1');
replyState=createReplyState({readOnly:passiveMail,request:replyRequest,attempts:createAttemptStore(attemptStorage),changed:renderMailSyncStatus,
  draftFor:id=>session?.user?.id?mailDrafts.forCase(session.user.id,id,'reply'):null,
  readSent:async receipt=>{
    const id=receipt.caseId,epoch=authEpoch;if(!session?.user?.id)throw Error('login_required');
    if(caseLoad?.id===id)await caseLoad.promise;
    // Finish a pre-existing auto-import before the authoritative read. A send
    // pending for this case prevents new PAUI090 flights until verification ends.
    if(caseMailSync.get(id).promise)await caseMailSync.get(id).promise;
    if(epoch!==authEpoch)throw Error('login_required');
    const fresh=await workspaceAuth.restore().catch(()=>null);
    if(!acceptActiveSession(fresh,epoch))throw Error('login_required');
    const [messages,links]=await Promise.all([api('/data/mail/'+id,{track:replyRequests}),api('/data/case/'+id+'/links',{track:replyRequests})]);
    if(epoch!==authEpoch)throw Error('login_required');return {messages,links};
  },
  applySent:(id,value,receipt)=>{
    if(id!==selected)return;
    applyIndexedMail(value.messages);
    if(tab!=='conversation')return;
    requestAnimationFrame(()=>{if(id!==selected||tab!=='conversation'||replyState.get().phase!=='sent'||replyState.get().receipt?.messageId!==receipt.messageId)return;
      $('reply-composer-host')?.querySelector('[data-reply-notice]')?.scrollIntoView({block:'start'});
      central.querySelector('[data-message="'+receipt.messageId+'"]')?.scrollIntoView({block:'nearest'});
    });
  }
});
replyComposer=createReplyComposer({state:replyState,readHistory:async id=>{
  if(id!==selected)throw Error('case_changed');
  const [mail,audit]=await Promise.all([api('/data/mail-live/'+id),api('/data/case/'+id+'/audit')]);
  return {messages:mail.messages.filter(m=>m.direction==='outbound'),audit,status:mail.status};
}});
caseMailSync=createCaseMailSync({read:api,canDispatch:id=>Boolean(session?.user?.id&&id===selected&&tab==='conversation'),
  write:(input,isCurrent)=>authenticatedMailRequest(input,isCurrent,{track:mailSyncRequests,timeout:65000}),
  changed:id=>{if(id===selected&&tab==='conversation')renderMailSyncStatus();},
  apply:async(id,result)=>{
    const ownerId=session?.user?.id,epoch=selectionEpoch;
    let followup;
    if(cases.find(c=>c.id===id)?.status==='closed'){
      const rows=await api('/data/case/'+id+'/closed-followup');
      if(!Array.isArray(rows)||rows.length>1||rows.some(row=>row.inquiry_id!==id))throw Error('closed_reply_unavailable');
      followup=rows[0]||null;
    }
    if(id!==selected||epoch!==selectionEpoch||ownerId!==session?.user?.id)return;
    cases=cases.map(c=>c.id===id?{...c,attention:result.attention,attentionLoaded:true,...(followup!==undefined?{closedFollowup:followup}:{})}:c);
    if(id!==selected)return;
    renderList();
    applyIndexedMail(result.messages);
    if(tab!=='conversation')renderInspector();else updateClosedFollowupControl();
    if(tab==='overview'){
      const brief=$('overview-next-action'),saved=attention(current());
      brief.classList.toggle('warn',saved.needsReview===true);
      brief.querySelector('small').textContent=saved.label;
    }
  }});
setInterval(()=>{if(session&&session.expires_at*1000<=Date.now())replyState.invalidateAuth();replyState.expire();},1000);
// Refresh the derived schedule at the JST day boundary without touching saved records.
let listDisplayDay=jstDate();
function refreshListDate(){
  const day=jstDate();
  if(day!==listDisplayDay){listDisplayDay=day;if(session&&!listLoading)renderList();}
}
function scheduleListDateRefresh(){
  const shifted=Date.now()+9*60*60*1000;
  const untilMidnight=24*60*60*1000-(shifted%(24*60*60*1000));
  setTimeout(()=>{refreshListDate();scheduleListDateRefresh();},untilMidnight+100);
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshListDate();});
scheduleListDateRefresh();
render();

workspaceAuth.subscribe?.((event,value)=>{
  if(event==='SIGNED_OUT'){signOut(false);return;}
  if(event!=='SIGNED_IN'&&event!=='TOKEN_REFRESHED')return;
  lastAuthSignal={userId:value?.user?.id};
  if(!session)return;
  if(event==='TOKEN_REFRESHED')acceptActiveSession(value,authEpoch);
  if(event==='SIGNED_IN'&&value?.user?.id!==session.user?.id)signOut(false);
});
window.addEventListener('focus',async()=>{
  if(!session)return;
  const epoch=authEpoch,restored=await workspaceAuth.restore().catch(()=>null);
  acceptActiveSession(restored,epoch);
});
async function restoreWorkspace(){
  const epoch=authEpoch,authSignal=lastAuthSignal;
  try{
    const startupTiming=passiveMail&&new URL(location.href).searchParams.get('startup-timing')==='1'
      ?{authStart:Math.round(performance.now())}:null;
    const restored=await workspaceAuth.restore();
    if(startupTiming)startupTiming.authEnd=Math.round(performance.now());
    await showWorkspace(restored,epoch,authSignal,startupTiming);
  }catch{
    if(epoch===authEpoch)$('login-status').textContent='既存セッションを確認できません。管理者でログインしてください。';
  }
}
window.addEventListener('pageshow',event=>{if(event.persisted)void restoreWorkspace();});
void restoreWorkspace();
