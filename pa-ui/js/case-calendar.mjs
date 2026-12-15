import {statusText} from './model.mjs';
import {isJapanHoliday} from './japan-holidays.mjs';

const weekdays=['日','月','火','水','木','金','土'];
const cancelled=new Set(['cancelled','declined','schedule_unavailable']);
const dateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'});
const yyyyMmDd=date=>date.toISOString().slice(0,10);
export function appointmentTime(row){
  const start=row.start_time?.slice(0,5),end=row.end_time?.slice(0,5);
  if(start&&end)return start+'–'+end;
  if(start)return '開始 '+start;
  if(end)return '終了 '+end;
  return '時刻未定';
}
export function compareAppointmentTimes(a,b){
  if(!a.start_time&&!b.start_time)return 0;
  if(!a.start_time)return 1;
  if(!b.start_time)return -1;
  return a.start_time.localeCompare(b.start_time);
}
const colors=['#005da8','#9b3553','#1b7052','#895324','#6250a0','#99601a','#146d80','#a33e31','#506f26','#79546d','#345e96','#7e6321'];
export function caseColor(id){
  let hash=2166136261;
  for(const char of String(id||''))hash=Math.imul(hash^char.charCodeAt(0),16777619);
  return colors[(hash>>>0)%colors.length];
}
const parseDate=value=>{
  if(!/^\d{4}-\d{2}-\d{2}$/u.test(value||''))return null;
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(+date)&&yyyyMmDd(date)===value?date:null;
};

export function jstDate(now=new Date()){
  const parts=Object.fromEntries(dateFormat.formatToParts(now).map(({type,value})=>[type,value]));
  return parts.year+'-'+parts.month+'-'+parts.day;
}

export function caseCalendar(cases,month,appointments=[]){
  const first=parseDate(month+'-01');
  if(!first)throw Error('invalid_calendar_month');
  const end=new Date(+first);
  end.setUTCMonth(end.getUTCMonth()+1);
  const start=new Date(+first);
  start.setUTCDate(start.getUTCDate()-start.getUTCDay());
  const entries=new Map();
  let undated=0;
  const managedCases=cases.filter(item=>item.desk_schedule_only!==true);
  for(const item of managedCases){
    if(item.deleted_at)continue;
    const confirmed=parseDate(item.progress?.confirmed_event_date);
    const date=confirmed||parseDate(item.event_date);
    if(!date){undated++;continue;}
    if(date<first||date>=end)continue;
    const day=yyyyMmDd(date);
    const booked=Boolean(confirmed)&&!cancelled.has(item.status);
    const label=cancelled.has(item.status)?statusText(item):booked?'確保日':'開催希望日';
    const rows=entries.get(day)||[];
    rows.push({item,label,kind:'event'});
    entries.set(day,rows);
  }
  const byId=new Map(managedCases.map(item=>[item.id,item]));
  for(const appointment of appointments){
    const item=byId.get(appointment.inquiry_id), date=parseDate(appointment.appointment_date);
    if(!item||item.deleted_at||!date||date<first||date>=end)continue;
    const day=yyyyMmDd(date),rows=entries.get(day)||[];
    rows.push({item,appointment,label:appointment.title,kind:'appointment'});
    entries.set(day,rows);
  }
  for(const rows of entries.values())rows.sort((a,b)=>{
    if(a.kind!==b.kind)return a.kind==='event'?-1:1;
    return a.kind==='appointment'?compareAppointmentTimes(a.appointment,b.appointment):0;
  });
  const days=[];
  while(start<end||start.getUTCDay()!==0){
    const date=yyyyMmDd(start);
    days.push({date,day:start.getUTCDate(),inMonth:start>=first&&start<end});
    start.setUTCDate(start.getUTCDate()+1);
  }
  return {days,entries,undated};
}

export function createCaseCalendar({displayText,onSelect,onCreate,onEdit,onPick}){
  let dialog, lastCases=[], lastAppointments=[], selectedDay=jstDate(), month=selectedDay.slice(0,7), expanded=true, showPicked=false, timer;
  document.addEventListener('click',event=>{
    if(dialog&&showPicked&&!dialog.contains(event.target)){showPicked=false;open(lastCases,lastAppointments);}
  });
  function close(){
    if(!dialog)return;
    const target=dialog;dialog=null;target.remove();
  }
  function open(cases,appointments=[]){
    lastCases=cases;lastAppointments=appointments;
    close();
    const today=jstDate();
    const target=document.createElement('section');
    dialog=target;
    dialog.className='case-calendar-inline';
    dialog.dataset.externalMoneyGuard='';
    dialog.setAttribute('aria-label','案件カレンダー');
    const make=(tag,text,root)=>{
      const node=document.createElement(tag);
      if(text)node.textContent=text;
      root.append(node);return node;
    };
    const button=(text,root,click)=>{
      const node=make('button',text,root);node.type='button';node.className='lightbtn';
      node.addEventListener('click',click);return node;
    };
    const heading=make('div','',target);heading.className='calendar-heading';
    make('strong','案件カレンダー',heading);
    const toggle=button('',heading,()=>{expanded=!expanded;showPicked=false;open(lastCases,lastAppointments);dialog.querySelector('.calendar-heading button')?.focus();});
    toggle.textContent=expanded?'▲':'▼';toggle.setAttribute('aria-expanded',String(expanded));
    toggle.setAttribute('aria-label',expanded?'案件カレンダーを折りたたむ':'案件カレンダーを展開する');
    if(!expanded){document.getElementById('case-calendar-host').append(target);return;}
    const controls=make('div','',target);controls.className='calendar-controls';
    const shift=offset=>{
      const work=parseDate(month+'-01');
      work.setUTCMonth(work.getUTCMonth()+offset);
      month=yyyyMmDd(work).slice(0,7);selectedDay=month===today.slice(0,7)?today:month+'-01';
      render();
    };
    button('前月',controls,()=>shift(-1));
    const currentMonth=make('strong','',controls);
    button('翌月',controls,()=>shift(1));
    button('今月',controls,()=>{month=today.slice(0,7);selectedDay=today;render();});
    const grid=make('div','',target);grid.className='calendar-month';
    const picked=make('h4','',target);picked.setAttribute('aria-live','polite');
    const list=make('div','',target);list.className='calendar-cases';
    const render=()=>{
      const view=caseCalendar(cases,month,appointments);
      currentMonth.textContent=Number(month.slice(0,4))+'年 '+Number(month.slice(-2))+'月';
      grid.replaceChildren();
      for(const weekday of weekdays)make('span',weekday,grid).className='calendar-weekday';
      for(const entry of view.days){
        if(!entry.inMonth){make('span','',grid);continue;}
        const records=view.entries.get(entry.date)||[],count=records.length;
        const day=button(String(entry.day),grid,event=>{
          if(event.detail>1)return;
          clearTimeout(timer);timer=setTimeout(()=>{showPicked=selectedDay!==entry.date||!showPicked;selectedDay=entry.date;onPick?.(entry.date);render();grid.querySelector('[aria-pressed="true"]')?.focus();},250);
        });
        day.addEventListener('dblclick',()=>{clearTimeout(timer);selectedDay=entry.date;showPicked=false;onCreate?.(entry.date);render();});
        day.dataset.weekday=String(parseDate(entry.date).getUTCDay());
        if(isJapanHoliday(entry.date))day.dataset.holiday='true';
        const events=records.filter(row=>row.kind==='event');
        if(events.length){day.dataset.hasCases='true';day.style.backgroundColor=caseColor(events[0].item.id);}
        day.setAttribute('aria-label',entry.date+' '+count+'件');
        day.setAttribute('aria-pressed',String(entry.date===selectedDay));
        if(entry.date===today)day.setAttribute('aria-current','date');
        const dots=records.filter(row=>row.kind==='appointment').concat(events.slice(1));
        if(dots.length){const marks=make('span','',day);marks.className='calendar-marks';for(const row of dots.slice(0,3)){const dot=make('i','',marks);dot.style.backgroundColor=caseColor(row.item.id);}if(dots.length>3)make('small','+'+(dots.length-3),marks);}
      }
      const rows=view.entries.get(selectedDay)||[];
      picked.textContent=selectedDay;
      picked.hidden=!showPicked||!rows.length;
      list.replaceChildren();
      list.hidden=!showPicked||!rows.length;
      for(const {item,label,appointment,kind} of rows){
        const action=button('',list,event=>{if(event.detail>1)return;clearTimeout(timer);timer=setTimeout(()=>onSelect(item.id),250);});
        action.style.borderLeft='4px solid '+caseColor(item.id);
        action.addEventListener('dblclick',()=>{clearTimeout(timer);onEdit?.(item.id,appointment||null);});
        make('strong',displayText(item.event_name||item.inquiry_number||'イベント名未設定'),action);
        make('small',(appointment?appointmentTime(appointment)+' ':'')+displayText(label),action);
        if(kind==='appointment')action.setAttribute('aria-label',displayText(item.event_name||item.inquiry_number||'案件')+' '+displayText(label)+' 編集は日程タブ');
      }
    };
    render();
    document.getElementById('case-calendar-host').append(target);
  }
  return {open,close};
}
