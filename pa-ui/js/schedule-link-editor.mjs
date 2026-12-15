import {mountDateTime} from './date-time-input.mjs';

const field=(name,label,options={})=>{
  const wrapper=document.createElement('label');
  wrapper.className='field';
  const text=document.createElement('span');
  text.textContent=label;
  const input=document.createElement(options.type==='textarea'?'textarea':'input');
  if(options.type!=='textarea')input.type=options.type||'text';
  input.name=name;
  input.required=options.required!==false;
  input.value=options.value||'';
  if(options.max)input.maxLength=options.max;
  if(options.type==='date'){
    const value=document.createElement('span');
    value.id='schedule-date-'+name;
    input.dataset.deskDate=value.id;
    wrapper.append(text,value,input);
  }else wrapper.append(text,input);
  return wrapper;
};

export function createScheduleLinkEditor(){
  let dialog;
  function close(){
    if(dialog?.open)dialog.close();
  }
  return {close,open({inquiry,latest,action,isCurrent,save}){
    if(dialog?.open||!isCurrent())return;
    const current=document.createElement('dialog');
    current.className='pa-commercial-dialog';
    dialog=current;
    const form=document.createElement('form');
    const title=document.createElement('h3');
    const issuing=action==='issue';
    title.textContent=issuing?'日程調整リンクを発行':'日程調整リンクを失効';
    current.setAttribute('aria-label',title.textContent);
    form.append(title);
    const hint=document.createElement('p');
    hint.className='hint';
    hint.textContent=issuing
      ? (latest&&!latest.revoked_at&&!latest.answered_at
        ? '新しいリンクの発行と同時に、現在のリンクを失効します。'
        : '入力した開催情報と条件を、リンクを受け取ったお客様に表示します。')
      : '発行済みのリンクから回答できなくなります。回答済みの記録は履歴で確認できます。';
    form.append(hint);
    if(issuing){
      const now=new Date();
      const expiry=new Date(now.valueOf()-now.getTimezoneOffset()*60000+7*86400000).toISOString().slice(0,13)+':00';
      form.append(
        field('event_name','公開するイベント名',{value:inquiry.public_event_name||inquiry.event_name,max:240}),
        field('event_date','開催希望日',{type:'date',value:String(inquiry.public_event_date||inquiry.event_date||'').slice(0,10)}),
        field('event_time','開催時間（任意）',{required:false,value:inquiry.public_event_time||inquiry.event_time,max:120}),
        field('venue','公開する会場',{value:inquiry.public_venue||inquiry.venue,max:300}),
        field('conditions','お客様に確認する条件',{type:'textarea',value:inquiry.public_conditions,max:10000}),
        field('expires','回答期限',{type:'datetime-local',value:expiry})
      );
    }
    const status=document.createElement('p');
    status.setAttribute('role','status');
    const actions=document.createElement('div');
    actions.className='actions actions--compact';
    const cancel=document.createElement('button');
    cancel.type='button';cancel.textContent='キャンセル';cancel.onclick=close;
    const submit=document.createElement('button');
    submit.type='submit';submit.textContent=issuing?'リンクを発行する':'リンクを失効する';
    actions.append(cancel,submit);
    form.append(status,actions);
    current.append(form);
    current.addEventListener('close',()=>{if(dialog===current)dialog=null;current.remove();},{once:true});
    form.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled||!isCurrent())return;
      const data=new FormData(form);
      const expires=issuing?new Date(String(data.get('expires'))):null;
      if(issuing&&(!Number.isFinite(expires.valueOf())||expires<=new Date())){
        status.textContent='現在より後の回答期限を指定してください。';return;
      }
      const token=issuing?btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
        .replace(/\+/gu,'-').replace(/\//gu,'_').replace(/=+$/u,''):null;
      const input={p_case:inquiry.id,p_expected_revision:inquiry.revision,p_expected_token:latest?.id||null,
        p_action:action,p_public_fields:issuing?Object.fromEntries(['event_name','event_date','event_time','venue','conditions']
          .map(name=>[name,String(data.get(name)).trim()])):null,p_token:token,p_expires_at:expires?.toISOString()||null};
      submit.disabled=true;cancel.disabled=true;
      try{
        await save(input,token);
        if(current.open)current.close();
      }catch(error){
        if(!isCurrent()||!current.open)return;
        status.textContent=error.message==='schedule_link_changed'?'案件かリンクが更新されました。最新状態を読み直してください。':
          'リンクの結果を確認できませんでした。案件の状態を読み直してください。';
        cancel.disabled=false;
      }
    };
    document.body.append(current);
    mountDateTime(current);
    current.showModal();
  }};
}
