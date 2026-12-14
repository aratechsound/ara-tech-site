export const STATUS = Object.freeze({new:'新規問い合わせ',new_inquiry:'新規問い合わせ',follow_up_pending:'フォロー待ち',waiting_customer_reply:'顧客回答待ち',hearing:'ヒアリング中',rough_estimate:'概算見積中',customer_intent_confirmed:'依頼意思確認済',schedule_coordination:'日程・人員調整中',reviewing:'内容確認中',second_form_not_issued:'日程フォーム未発行',second_form_issued:'日程フォーム発行済',customer_responded:'顧客回答済',schedule_unconfirmed:'日程未確定',schedule_adjusting:'日程調整中',needs_confirmation:'確認事項あり',declined:'見送り',schedule_confirmed:'日程確保完了',schedule_unavailable:'日程確保不可',on_hold:'保留',cancelled:'取消',closed:'対応終了',formal_order_confirmed:'正式受注済',legacy_order_review:'旧工程の受注記録・正式確認待ち',owner_payment_completed:'入金確認済みで完了'});
export const STEPS=['問い合わせ受付','ヒアリング','概算提示','依頼意思確認','日程・人員調整','正式見積','発注確認','予約確定','事前準備','最終確認','本番実施','請求','入金確認','完了'];
export const escape = x => String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const INQUIRY_FORM_SECTIONS = [
  ['受付サービス・依頼分野', [
    ['form_source','申込窓口'], ['form_service','受付サービス'], ['requested_services','希望業務']
  ]],
  ['開催内容', [
    ['event_name','催事名'], ['event_date','開催希望日'], ['event_time','開催時間'], ['event_status','開催状況'],
    ['venue_name','会場名'], ['venue_address','会場住所'], ['venue_type','会場種別'], ['expected_attendance','想定来場者数']
  ]],
  ['主催者', [
    ['organizer_type','主催者区分'], ['organizer_name','氏名・団体名'], ['organizer_representative','代表者'],
    ['organizer_email','メール'], ['organizer_phone','電話']
  ]],
  ['依頼者と依頼権限', [
    ['requester_name','依頼者氏名'], ['requester_organization','所属'], ['requester_relation','主催者との関係'],
    ['requester_authority','依頼権限']
  ]],
  ['連絡担当', [
    ['contact_source','連絡窓口の指定'], ['contact_name','担当者氏名'], ['contact_email','メール'],
    ['contact_phone','電話'], ['preferred_contact_method','希望する連絡方法']
  ]],
  ['支払担当・請求名義', [
    ['payer_source','支払担当の指定'], ['payer_name','担当者氏名'], ['payer_organization','所属'],
    ['payer_email','メール'], ['payer_phone','電話'], ['invoice_name','請求書の宛名']
  ]],
  ['原文・見積条件・質問', [
    ['event_overview','開催概要'], ['estimate_notes','見積り・準備情報'], ['questions','質問・連絡事項']
  ], true],
  ['同意', [['confirmation_consent','申込時の同意']]]
];
const inquiryFormSource = {direct:'PAお問い合わせフォーム',contact:'総合お問い合わせ',
  'pa-rental':'PAレンタルページ','stage-production':'ステージ制作ページ'};

export function inquiryFormSections(firstFormData){
  const form=firstFormData||{};
  return INQUIRY_FORM_SECTIONS.map(([title,fields,longText])=>({title,longText,fields:fields.map(([key,label])=>{
    const raw=form[key];
    let value=raw;
    if(!Object.hasOwn(form,key))value='未取得';
    else if(key==='confirmation_consent'&&typeof raw==='boolean')value=raw?'同意あり':'同意なし';
    else if(key==='form_source')value=inquiryFormSource[raw]||raw;
    if(Array.isArray(value))value=value.join('、');
    if(value===null||value===undefined||value===''){
      const notApplicable=key==='organizer_representative'&&form.organizer_type==='個人'
        ||key==='form_service'&&['direct','contact'].includes(form.form_source);
      value=notApplicable?'対象外':'未記入';
    }
    return {key,label,value};
  })}));
}

// PAUI-009 completion authority: explicit saved close/terminal records only.
// Event dates, event completion, payment balance and settlement never close a case.
const TERMINAL_CASE_STATUSES=new Set(['closed','cancelled','declined','schedule_unavailable']);
export function isClosedCase(c){return TERMINAL_CASE_STATUSES.has(c.status)||Boolean(c.progress?.closed_at);}
export function displayStatus(c){
  const p=c.progress||{};
  if(c.status==='closed'&&p.close_reason==='payment_received')return 'owner_payment_completed';
  if(c.case_type==='PA_EVENT'&&!c.deleted_at){
    if(TERMINAL_CASE_STATUSES.has(c.status))return c.status;
    if(p.closed_at)return 'closed';
    if(c.status==='on_hold'||p.is_on_hold)return 'on_hold';
    if(c.commercialSummary ? c.commercialSummary.accepted_contract_id : p.formal_contract_id)return 'formal_order_confirmed';
    if(c.status==='formal_order_confirmed'||p.booking_confirmed_on&&p.estimate_approved_on)return 'legacy_order_review';
  }
  return c.status;
}
export function statusText(c){return STATUS[displayStatus(c)]||'状態未定義';}
export function paymentClosureBasis(c,auditRows){
  const closedAt=c.progress?.closed_at;
  if(displayStatus(c)!=='owner_payment_completed'||!closedAt)return null;
  const actions=new Set();
  for(const row of auditRows){
    // The close and audit entries share the same transaction timestamp.
    if(row.occurred_at!==closedAt)continue;
    if(row.action==='owner_payment_completion_confirmed'&&row.details?.confirmation_source==='owner_attestation')
      actions.add('Owner申告で完了');
    if(row.action==='payment_confirmed_and_closed'||row.action==='payment_confirmed_and_closed_v5')
      actions.add('入金記録に基づく完了');
  }
  return actions.size===1?[...actions][0]:null;
}
export function statusColor(c){const s=displayStatus(c);return /cancelled|declined|unavailable/.test(s)?'red':/confirmed|completed/.test(s)?'green':/hold|confirmation|legacy_order_review/.test(s)?'amber':'blue';}
export function eventDate(c){return c.progress?.confirmed_event_date||c.event_date||null;}
export function sortCases(items,order='event'){
  return [...items].sort((a,b)=>{
    if(order==='received')return String(b.received_at||'').localeCompare(String(a.received_at||''))||String(a.id).localeCompare(String(b.id));
    return String(eventDate(a)||'9999-99-99').localeCompare(String(eventDate(b)||'9999-99-99'))||String(a.received_at||'').localeCompare(String(b.received_at||''))||String(a.id).localeCompare(String(b.id));
  });
}
export function attention(c){
  if(c.recontact_closed_at&&c.status==='closed'){
    return {known:true,label:'対応終了（再連絡で再開）',needsReview:false};
  }
  if(!c.attentionLoaded)return {known:false,label:'新着状態未取得',needsReview:null};
  if(!c.attention)return {known:false,label:'新着状態未登録',needsReview:null};
  const state=c.attention.attention_state;
  if(state==='new_customer_reply')return {known:true,label:'顧客返信・未確認',needsReview:true};
  if(state==='handled')return {known:true,label:'確認済み',needsReview:false};
  if(state==='waiting_customer')return {known:true,label:'顧客回答待ち',needsReview:false};
  if(state==='none')return {known:true,label:'保存済み新着なし',needsReview:false};
  return {known:false,label:'新着状態未定義',needsReview:null};
}
export function paymentAttention(c){
  if(c.case_type==='PA_EVENT'&&c.paymentSummaryFailed)return {needsReview:isClosedCase(c),label:'支払い状態未取得'};
  const status=c.commercialSummary?.payment_status;
  if(status==='review')return {needsReview:true,label:'支払い・要確認'};
  if(status==='unconfirmed')return {needsReview:true,label:'支払い未確認'};
  return {needsReview:false,label:null};
}
export function closedFollowup(c){return c.status==='closed' && c.closedFollowup?.pending===true;}
export function reviewCounts(items){
  const managed=items.filter(c=>c.desk_schedule_only!==true);
  return {needsReview:managed.filter(c=>attention(c).needsReview===true||paymentAttention(c).needsReview||closedFollowup(c)).length,unknown:managed.filter(c=>!attention(c).known).length};
}
export function filterCases(items,{term='',review='active',type='',status='',year='',step=''}={}){
  const q=term.toLocaleLowerCase('ja').trim();
  return items.filter(c=>(!q||[c.event_name,c.organization_name,c.customer_name,c.contact_name,c.venue,c.inquiry_number,c.case_type].join(' ').toLocaleLowerCase('ja').includes(q))
    &&(c.desk_schedule_only!==true||review==='all')
    &&(review!=='active'||!isClosedCase(c)||paymentAttention(c).needsReview||closedFollowup(c)||attention(c).needsReview===true)
    &&(review!=='completed'||isClosedCase(c))
    &&(review!=='unread'||attention(c).needsReview===true)
    &&(review!=='action'||paymentAttention(c).needsReview||closedFollowup(c)||!isClosedCase(c)&&(attention(c).needsReview===true||['needs_confirmation','on_hold','follow_up_pending'].includes(c.status)||c.progress?.is_on_hold))
    &&(!type||c.case_type===type)&&(!status||displayStatus(c)===status)&&(!year||String(eventDate(c)||'').startsWith(year))&&(!step||String(c.progress?.current_step||'')===step));
}
export function scheduleState(token,now=Date.now()){
  if(!token)return '保存済みURLなし';
  if(token.revoked_at)return '失効';
  const expires=Date.parse(token.expires_at);
  if(expires<=now)return token.answered_at?'回答済み・期限切れ':'期限切れ';
  if(token.answered_at)return '回答済み';
  if(!Number.isFinite(expires))return '期限未確認';
  return '有効（保存済み状態）';
}
export function scheduleResponseLabel(row){return ({agree:'条件に同意し、日程調整を依頼',decline:'条件に同意せず、日程調整を依頼しない',question:'ARA-TECHへ確認したい'})[row.decision]||row.schedule_availability||row.availability||row.decision||row.status||'保存済み回答';}
export function documentChange(item,versions=[]){
  // Missing review evidence is never projected as unread NEW.
  // Updates use recorded revision facts, independent of selection/seen state.
  if(item.is_new===true)return 'NEW';
  if(versions.length>1||/^v?(?:[2-9]|[1-9]\d+)/i.test(String(item.version_label||'')))return '更新あり';
  if(versions.length===1)return '初版・確認状態未取得';
  return '確認状態未取得';
}
export function flattenMaterials(model){
  return (model.cards||[]).map(card=>{
    const current=(card.versions||[]).find(v=>v.id===card.current_version_id);
    return {key:'version:'+String(current?.id||card.id),asset_kind:'version',asset_id:current?.id||null,title:card.title||current?.display_filename||'名称未設定',filename:current?.display_filename||card.title||'資料',mime_type:current?.mime_type||'',owner_kind:card.owner_kind,category:card.category,version_label:current?.version_label||'版数未提供',updated_at:current?.source_created_at||current?.created_at||null,versions:card.versions||[],current,change:current?documentChange(current,card.versions):'原本未登録',source:'portal'};
  }).concat((model.photos||[]).map(p=>({key:'photo:'+p.id,asset_kind:'photo',asset_id:p.id,title:p.caption||p.display_filename,filename:p.display_filename,mime_type:p.mime_type,owner_kind:p.owner_kind,version_label:'版数未提供',updated_at:p.source_created_at||p.created_at,versions:[],current:p,change:'確認状態未取得',source:'portal'})));
}
export function commercialMaterials(snapshot){
  return (snapshot.documents||[]).map(d=>({key:'document:'+d.id,asset_kind:'document',asset_id:d.id,title:d.original_filename,filename:d.original_filename,mime_type:d.mime_type,owner_kind:'administrator',version_label:(snapshot.estimates||[]).find(e=>e.document_id===d.id)?.revision_number??'版数未提供',updated_at:d.created_at,versions:[],current:d,change:'確認状態未取得',source:'commercial'}));
}
export function publicScope(owner){return ({organizer:'主催者',ara_tech:'ARA-TECH',shared:'共有',performer:'出演者',administrator:'管理者'})[owner]||'未取得';}
