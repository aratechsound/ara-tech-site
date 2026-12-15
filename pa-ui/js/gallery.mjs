import {createPortalDocumentView} from './portal-document-view.mjs';
import {resetPrivacy} from './pa-workspace-privacy.mjs';
import {escape,publicScope} from './model.mjs';
import {fileType} from './mail-model.mjs';
let pdfjsPromise,serial=0;
async function getPdfjs(){
  if(!pdfjsPromise)pdfjsPromise=import('/pa-ui/vendor/pdf.mjs').then(m=>{m.GlobalWorkerOptions.workerSrc='/pa-ui/vendor/pdf.worker.mjs';return m;});
  return pdfjsPromise;
}
export function previewError(e){
  const codes={gmail_not_configured:'Gmail読取設定が未接続',provider_read_failed:'Gmail原本の読取に失敗しました',provider_read_denied:'Gmail原本の閲覧が拒否されました',canonical_attachment_path_unavailable:'未取得 / 正規の添付読取経路が未接続',body_read_path_unavailable:'本文未取得 / 保存済み抜粋なし・正規の本文読取経路が未接続',not_found:'原本なし / 404（削除・期限切れの可能性）',asset_identity_mismatch:'原本の整合性検証に失敗',preview_type_refused:'内容プレビュー非対応',read_timeout_or_cancelled:'読取がタイムアウトまたは中断されました'};
  const bindings={attachment_mail_mismatch:'原本未取得 / メールの添付索引との紐付けを検証できません',mail_binding_mismatch:'原本未取得 / 案件・メールの紐付けを検証できません',case_binding_mismatch:'原本未取得 / 案件・資料の紐付けを検証できません'};
  return codes[e.code]||bindings[e.code]||(e.status===403?'閲覧拒否 / 403（認証・ACLまたは資料の紐付け）':e.status===401?'認証が必要です':'原本未取得 / 読取失敗');
}
function canRetryOriginal(error){
  if([401,403,404,409].includes(error.status))return false;
  return error instanceof TypeError
    || ['provider_read_failed','read_unavailable','read_timeout_or_cancelled'].includes(error.code)
    || [408,429,502,504].includes(error.status);
}
// Shared by portal documents and mail attachments. Only separate money fields expire.
export function createGallery({requestBlob,isCurrent,onPreviewClose,downloadUnsupported=false}){
  const id='asset-preview-'+(++serial),urls=new Set(),records=new Map();
  let epoch=0,active=true,entries=[],root,view,dialog,documentSource,observer,previewEpoch=0;
  const current=()=>active&&isCurrent();
  const supported=item=>['application/pdf','image/png','image/jpeg','image/webp'].includes(item.mime_type);
  async function attachmentRecord(item){
    const generation=epoch;
    if(!current())throw Error('stale_asset');
    if(records.has(item.key))return records.get(item.key);
    const pending=(async()=>{
      const blob=await requestBlob(item);
      if(!current()||epoch!==generation)throw Error('stale_asset');
      const url=URL.createObjectURL(blob);urls.add(url);return {blob,url};
    })().catch(error=>{
      if(records.get(item.key)===pending)records.delete(item.key);
      throw error;
    });
    records.set(item.key,pending);return pending;
  }
  function ensureView(){
    if(!view)view=createPortalDocumentView({getAttachmentRecord:attachmentRecord,getPdfjs,orgText:key=>key,
      sourceLabel:()=>'',documentTime:()=>'',showToast:()=>{},dialogSelector:'#'+id,bodySelector:'#'+id+'-body',titleSelector:'#'+id+'-title',
      nextPreview:()=>++previewEpoch,isCurrentPreview:n=>n===previewEpoch&&current()});
    return view;
  }
  async function thumb(item,button,slot,generation){
    if(!item.asset_id){slot.textContent='原本未登録';return;}
    if(!supported(item)){slot.textContent=fileType(item);slot.className='file-icon';return;}
    try{
      if(item.mime_type==='application/pdf'){
        const canvas=document.createElement('canvas');canvas.setAttribute('aria-hidden','true');
        await ensureView().renderPdfPage(item,1,canvas,Math.max(button.clientWidth-12,90),button.clientHeight-10);
        if(current()&&epoch===generation&&slot.isConnected)slot.replaceWith(canvas);
      }else{
        const record=await attachmentRecord(item),img=document.createElement('img');img.alt=item.filename;img.src=record.url;await img.decode();
        if(current()&&epoch===generation&&slot.isConnected)slot.replaceWith(img);
      }
    }catch(e){if(current()&&epoch===generation&&slot.isConnected){slot.className='material-error';slot.textContent=previewError(e);button.dataset.error='true';}}
  }
  function scheduleThumbs(){
    observer?.disconnect();const generation=epoch;
    observer=new IntersectionObserver(changes=>{
      for(const change of changes)if(change.isIntersecting){
        const button=change.target;observer.unobserve(button);
        const item=entries.find(d=>d.key===button.dataset.materialKey),slot=button.firstElementChild;
        if(item&&slot)thumb(item,button,slot,generation);
      }
    },{root:null,rootMargin:'80px'});
    root.querySelectorAll('[data-material-key]').forEach(b=>observer.observe(b));
  }
  async function openPreview(item,trigger){
    if(!current()||!item.asset_id)return;
    resetPrivacy();if(dialog?.open)dialog.close();
    const generation=epoch;
    dialog=document.createElement('dialog');dialog.id=id;dialog.className='pa-material-preview-dialog';dialog.dataset.externalMoneyGuard='true';
    dialog.setAttribute('aria-labelledby',id+'-title');
    documentSource=item.source;
    const header=document.createElement('header');header.className='pro-preview-header';
    const title=document.createElement('h3');title.id=id+'-title';title.textContent=item.filename;
    const body=document.createElement('div');body.id=id+'-body';body.className='preview-content';body.textContent='原本を取得中…';
    const controls=document.createElement('div');controls.className='preview-controls';
    const close=document.createElement('button');close.type='button';close.textContent='閉じる';close.autofocus=true;const opened=dialog;close.onclick=()=>opened.close();
    header.append(title,close);opened.append(header,controls,body);document.body.append(opened);opened.showModal();
    let renderId=0,page=1,zoom=1,pages=1;
    const alive=()=>current()&&epoch===generation&&opened.isConnected&&opened.open;
    opened.addEventListener('close',()=>{
      ++renderId;opened.remove();
      if(dialog!==opened)return;
      dialog=null;documentSource=null;
      if(current()){
        trigger?.focus({preventScroll:true});
        onPreviewClose?.(item);
      }
    },{once:true});
    if(!supported(item)&&!downloadUnsupported){body.textContent=fileType(item)+' / 内容プレビュー非対応。原本の取得・ダウンロードは行いません。';return;}
    async function renderOriginal(){
      if(!alive())return;
      controls.replaceChildren();
      body.textContent='原本を取得中…';
      let record;
      try{record=await attachmentRecord(item);}
      catch(error){
        if(!alive())return;
        body.textContent=previewError(error);
        if(canRetryOriginal(error)){
          const retry=document.createElement('button');
          retry.type='button';retry.textContent='原本を再取得';
          retry.onclick=()=>void renderOriginal();
          controls.append(retry);
        }
        return;
      }
      if(!alive())return;
      try{
        const download=document.createElement('a');
        download.className='lightbtn';
        download.textContent='原本をダウンロード';
        download.href=record.url;
        download.download=item.filename;
        if(!supported(item)){body.textContent=fileType(item)+' / プレビューに対応していません。原本をダウンロードできます。';controls.append(download);return;}
        if(item.mime_type!=='application/pdf'){
          const img=document.createElement('img');img.src=record.url;img.alt=item.filename;
          await img.decode();if(!alive())return;
          body.replaceChildren(img);controls.append(download);return;
        }
        const pdf=await ensureView().getPdfDocument(item);if(!alive())return;pages=pdf.numPages;
        const prev=document.createElement('button'),next=document.createElement('button'),minus=document.createElement('button'),plus=document.createElement('button'),label=document.createElement('span');
        prev.textContent='前のページ';next.textContent='次のページ';minus.textContent='縮小';plus.textContent='拡大';label.setAttribute('aria-live','polite');controls.append(prev,label,next,minus,plus);
        async function draw(){
          if(!alive())return;
          const ticket=++renderId,canvas=document.createElement('canvas');canvas.setAttribute('aria-label','PDF '+page+'ページ');
          label.textContent=page+' / '+pages+'ページ · '+Math.round(zoom*100)+'%';prev.disabled=page===1;next.disabled=page===pages;minus.disabled=zoom<=.5;plus.disabled=zoom>=2;
          try{
            await ensureView().renderPdfPage(item,page,canvas,Math.max(280,body.clientWidth-28)*zoom,Infinity,Infinity);
            if(alive()&&ticket===renderId){
              body.replaceChildren(canvas);
              if(!download.isConnected)controls.append(download);
            }
          }
          catch(e){if(alive()&&ticket===renderId)body.textContent=previewError(e);}
        }
        prev.onclick=()=>{page=Math.max(1,page-1);draw();};next.onclick=()=>{page=Math.min(pages,page+1);draw();};minus.onclick=()=>{zoom=Math.max(.5,zoom-.25);draw();};plus.onclick=()=>{zoom=Math.min(2,zoom+.25);draw();};await draw();
      }catch(e){if(alive())body.textContent=previewError(e);}
    }
    await renderOriginal();
  }
  function mount(target,items,{compact=false,showSource=false}={}){
    root=target;entries=items;
    root.innerHTML=items.map(d=>`<article class="material-card ${compact?'attachment-card':''}"><button class="material-thumb" data-material-key="${escape(d.key)}" aria-label="${escape(d.filename)} の拡大プレビュー" ${d.asset_id?'':'disabled'}><span class="thumb-lock">${d.asset_id?'プレビューを準備中…':'原本未登録'}</span></button><div class="material-meta"><div class="material-name">${escape(d.title||d.filename)}</div>${compact?'':`<div class="material-info">${d.filename!==d.title?escape(d.filename)+'<br>':''}更新 ${escape(d.updated_at?new Date(d.updated_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'}):'未提供')}<br>版 ${escape(d.version_label)}<br>公開区分 ${escape(d.access_scope||'未確認（閲覧時に権限を確認）')}<br>所有者 ${escape(publicScope(d.owner_kind))}</div>`}<div class="material-badges"><span class="tiny neutral">${escape(fileType(d))}</span>${Number.isFinite(Number(d.size))&&d.size!=null?'<span class="tiny neutral">'+Math.ceil(Number(d.size)/1024)+' KB</span>':''}${compact?'':'<span class="tiny neutral">'+escape(d.change)+'</span>'}</div>${(d.versions||[]).length>1?'<details class="material-info"><summary>版履歴 '+d.versions.length+'件</summary>'+d.versions.map(v=>`<div>版 ${escape(v.version_label||'未提供')} / ${escape(v.created_at||'日付未提供')}</div>`).join('')+'</details>':''}</div></article>`).join('')||'<div class="empty-state">取得済み資料はありません</div>';
    root.querySelectorAll('.material-card').forEach((card,index)=>{
      const item=items[index];card.querySelector('.material-name').title=item.filename;
      if(item.asset_kind==='archive'){
        const meta=card.querySelector('.material-info'),details=document.createElement('details');
        const summary=document.createElement('summary');summary.textContent='ファイルの詳細';
        meta.replaceWith(details);details.append(summary,meta);
      }
      if(showSource){
        const source=document.createElement('div');source.className='attachment-source';
        const at=item.source_at&&Number.isFinite(Date.parse(item.source_at))?new Date(item.source_at).toLocaleString('ja-JP'):'日時未提供';
        source.textContent=(item.source_direction==='outbound'?'送信':item.source_direction==='inbound'?'受信':'方向未取得')+' '+at+' / '+(item.source_subject||'件名未提供');
        source.title=source.textContent+' / メールID '+item.message_id;source.dataset.sourceMessage=item.message_id;
        const ref=document.createElement('span');ref.className='attachment-source-ref';ref.textContent='メールID '+item.message_id;source.append(ref);card.querySelector('.material-meta').append(source);
      }
    });
    root.querySelectorAll('[data-material-key]').forEach(b=>b.onclick=()=>{const item=entries.find(d=>d.key===b.dataset.materialKey);if(item)openPreview(item,b);});scheduleThumbs();
  }
  function dispose(){
    active=false;++epoch;++previewEpoch;observer?.disconnect();if(view){view.clear();view=null;}if(dialog?.open)dialog.close();for(const url of urls)URL.revokeObjectURL(url);urls.clear();records.clear();root=null;entries=[];
  }
  return {mount,dispose,openPreview,previewSource:()=>dialog?.open?documentSource:null};
}
