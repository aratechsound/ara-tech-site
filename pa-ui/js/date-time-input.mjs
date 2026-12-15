const weekdays = new Intl.DateTimeFormat('ja-JP',{weekday:'short',timeZone:'UTC'});

export function dateWithWeekday(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value||'')) return value || '';
  const day=new Date(value+'T00:00:00Z');
  if (!Number.isFinite(+day) || day.toISOString().slice(0,10)!==value) return value;
  return value+'（'+weekdays.format(day)+'）';
}

export function normalizeClock(value) {
  const text=value.trim().replace(/[０-９]/gu,digit=>String(digit.charCodeAt(0)-0xff10)).replaceAll('：',':');
  if (!text) return '';
  const short=text.match(/^(\d{1,2})(?::(\d{2}))?$/u);
  const compact=text.match(/^(\d{1,2})(\d{2})$/u);
  const parts=short||compact;
  if (!parts || Number(parts[1])>23 || Number(parts[2]||0)>59) return null;
  return parts[1].padStart(2,'0')+':'+(parts[2]||'00');
}

const slots = Array.from({length:96},(_,i)=>String(Math.floor(i/4)).padStart(2,'0')+':'+String(i%4*15).padStart(2,'0'));

export function clockField(name,label,value,escape) {
  return `<div class="desk-clock"><label for="clock-${name}">${label}</label><div class="desk-clock-field">
    <input id="clock-${name}" aria-expanded="false" aria-controls="clock-options-${name}" name="${name}" data-desk-clock
      autocomplete="off" inputmode="numeric" maxlength="5" placeholder="未定" value="${escape(value||'')}">
    <button type="button" aria-label="${label}の時刻候補" data-clock-toggle>▾</button>
    <div id="clock-options-${name}" data-clock-options class="desk-clock-options" hidden></div></div></div>`;
}

export function validateClock(input) {
  const value=normalizeClock(input.value);
  input.setCustomValidity(value===null?'時刻を0:00〜23:59の範囲で入力してください。':'');
  if (value!==null) input.value=value;
  return value!==null;
}

export function mountDateTime(root) {
  for (const date of root.querySelectorAll('input[type="date"][data-desk-date]')) {
    const out=root.querySelector('#'+date.dataset.deskDate);
    if (!out) continue;
    const update=()=>{
      const full=dateWithWeekday(date.value);
      out.textContent=out.id==='appointment-written-date'?full.slice(date.value.length):full;
    };
    date.addEventListener('input',update);
    update();
  }
  for (const input of root.querySelectorAll('[data-desk-clock]')) {
    const field=input.parentElement, host=field.querySelector('[data-clock-options]');
    const toggle=field.querySelector('[data-clock-toggle]');
    const hide=()=>{host.hidden=true;input.setAttribute('aria-expanded','false');};
    const open=(focus=false)=>{
      if(input.disabled)return;
      if(!host.childElementCount)for(const time of slots){
        const option=document.createElement('button');
        option.type='button';option.textContent=time;
        const select=()=>{
          if(host.hidden||input.disabled)return;
          input.value=time;
          validateClock(input);
          input.dispatchEvent(new Event('input',{bubbles:true}));
          input.focus({preventScroll:true});
          hide();
        };
        option.onpointerdown=event=>{
          if(event.button!==0)return;
          event.preventDefault();
          select();
        };
        option.onclick=select;
        host.append(option);
      }
      for(const other of root.querySelectorAll('[data-clock-options]:not([hidden])')){
        if(other===host)continue;
        other.hidden=true;
        other.parentElement.querySelector('[data-desk-clock]')?.setAttribute('aria-expanded','false');
      }
      const bounds=field.getBoundingClientRect();
      const above=bounds.top,below=innerHeight-bounds.bottom;
      const up=below<210&&above>below;
      host.style.top=up?'auto':'100%';host.style.bottom=up?'100%':'auto';
      host.style.maxHeight=Math.max(32,Math.min(208,(up?above:below)-12))+'px';
      host.hidden=false;
      input.setAttribute('aria-expanded','true');
      const now=new Date(), value=normalizeClock(input.value) || String(now.getHours()).padStart(2,'0')+':00';
      const nearest=slots.findIndex(slot=>slot>=value);
      const option=host.children[nearest===-1?95:nearest];
      host.scrollTop=Math.max(0,option.offsetTop-host.clientHeight/2);
      if(focus)option.focus({preventScroll:true});
    };
    input.oninput=()=>{
      input.setCustomValidity('');
      hide();
    };
    input.onblur=()=>{
      const previous=input.value;
      if(validateClock(input)&&previous!==input.value)input.dispatchEvent(new Event('input',{bubbles:true}));
    };
    toggle.onclick=()=>host.hidden?open(true):hide();
    field.onfocusout=event=>{if(!field.contains(event.relatedTarget))hide();};
    field.onkeydown=event=>{
      if(event.key==='Escape'&&!host.hidden){event.stopPropagation();input.focus();hide();}
      if(event.key==='ArrowDown'&&event.target===input){event.preventDefault();open(true);}
      if((event.key==='ArrowDown'||event.key==='ArrowUp')&&host.contains(event.target)){
        event.preventDefault();(event.key==='ArrowDown'?event.target.nextElementSibling:event.target.previousElementSibling)?.focus();
      }
    };
  }
}
