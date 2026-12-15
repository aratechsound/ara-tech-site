'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {chromium}=require('playwright');
const {PGlite}=require('@electric-sql/pglite');
const {createFixture}=require('./helpers/ara-case-fixture.cjs');

const root=path.resolve(__dirname,'..');
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222',c='33333333-3333-4333-8333-333333333333';
const cases=[{id:a,event_name:'メイクイベント',event_date:'2026-12-26'},
  {id:b,event_name:'お笑いライブ',event_date:'2026-12-19'},
  {id:c,event_name:'学会・研究発表会',event_date:'2026-12-22'}]
  .map(item=>({...item,inquiry_number:item.id,status:'new_inquiry',case_type:'PA_EVENT'}));
let appointments=[{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',inquiry_id:a,title:'事前打ち合わせ',appointment_date:'2026-12-16',start_time:'10:00:00',updated_at:'1'},
  {id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',inquiry_id:c,title:'現地調査 12,000円',appointment_date:'2026-12-16',start_time:'15:00:00',updated_at:'1'}];
let saveCalls=0;
let nextId=0;

async function database(){
  const db=new PGlite();
  try{
    await db.exec(`create role anon; create role authenticated; create table pa_inquiries(id uuid primary key,deleted_at timestamptz); create function is_work_admin() returns boolean language sql as $$select current_setting('test.admin',true)='yes'$$; grant select on pa_inquiries to authenticated;`);
    await db.exec(fs.readFileSync(path.join(root,'supabase/migrations/20261207010000_paui125_case_appointments.sql'),'utf8'));
    await db.query('insert into pa_inquiries(id) values ($1)',[a]);
    await db.exec("set role authenticated; set test.admin='yes'");
    const created=(await db.query("insert into pa_case_appointments(inquiry_id,title,appointment_date,start_time) values ($1,'打ち合わせ','2026-12-16','10:00') returning *",[a])).rows[0];
    const updated=(await db.query("update pa_case_appointments set start_time='11:00' where id=$1 and updated_at=$2 returning *",[created.id,created.updated_at])).rows[0];
    assert(updated);assert(updated.updated_at.getTime()>created.updated_at.getTime());
    assert.equal((await db.query("update pa_case_appointments set title='lost' where id=$1 and updated_at=$2 returning id",[created.id,created.updated_at])).rows.length,0);
    await assert.rejects(db.query('update pa_case_appointments set inquiry_id=$1 where id=$2',[c,created.id]));
    await db.exec("set test.admin='no'");
    assert.equal((await db.query('select * from pa_case_appointments')).rows.length,0);
    assert.equal((await db.query("update pa_case_appointments set title='bad' where id=$1 returning id",[created.id])).rows.length,0);
    assert.equal((await db.query('delete from pa_case_appointments where id=$1 returning id',[created.id])).rows.length,0);
    await assert.rejects(db.query("insert into pa_case_appointments(inquiry_id,title,appointment_date,start_time) values ($1,'x','2026-12-16','10:00')",[a]));
    await db.exec('reset role; set role anon');
    await assert.rejects(db.query('select * from pa_case_appointments'));
    await db.exec('reset role');
    await db.query('update pa_inquiries set deleted_at=now() where id=$1',[a]);
    assert.equal((await db.query('select count(*)::int n from pa_case_appointments')).rows[0].n,1);
    await db.query('update pa_inquiries set deleted_at=null where id=$1',[a]);
    await assert.rejects(db.query('delete from pa_inquiries where id=$1',[a]));
    await db.exec("set app.pa_case_delete_mode='purge'");
    await db.query('delete from pa_inquiries where id=$1',[a]);
    assert.equal((await db.query('select count(*)::int n from pa_case_appointments')).rows[0].n,0);
  }finally{await db.close();}
}

async function caseLifecycle(){
  const f=await createFixture();
  try{
    await f.db.exec(fs.readFileSync(path.join(root,'supabase/migrations/20261207010000_paui125_case_appointments.sql'),'utf8'));
    await f.db.query("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status,first_form_data) values($1,'FIXTURE-125','Fixture','fixture@example.invalid','AV_INSTALL','new_inquiry','{}')",[a]);
    await f.db.query("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status,first_form_data) values($1,'FIXTURE-125-B','Fixture','fixture2@example.invalid','AV_INSTALL','new_inquiry','{}')",[b]);
    await f.db.query("insert into pa_case_appointments(inquiry_id,title,appointment_date,start_time) values($1,'確認','2026-12-16','10:00')",[a]);
    await f.db.query("insert into pa_case_appointments(inquiry_id,title,appointment_date,start_time) values($1,'別案件','2026-12-16','11:00')",[b]);
    const security=(await f.db.query("select p.prosecdef, p.proconfig, has_function_privilege('authenticated',p.oid,'execute') as auth_exec,has_function_privilege('anon',p.oid,'execute') as anon_exec from pg_proc p where p.oid='public.paui125_purge_case_appointments()'::regprocedure")).rows[0];
    assert(security.prosecdef);assert(security.proconfig.includes('search_path=pg_catalog, public'));assert.equal(security.auth_exec,false);assert.equal(security.anon_exec,false);
    await f.db.exec("set role authenticated; set app.pa_case_delete_mode='purge'");
    await assert.rejects(f.db.query('delete from pa_inquiries where id=$1',[a]));
    await f.db.exec("reset role; reset app.pa_case_delete_mode");
    const count=async()=>Number((await f.db.query('select count(*) n from pa_case_appointments where inquiry_id=$1',[a])).rows[0].n);
    assert.equal((await f.db.query("select result from trash_pa_case($1,'other',$2)",[a,f.actor])).rows[0].result,'trashed');
    assert.equal(await count(),1);
    assert.equal((await f.db.query('select result from restore_pa_case($1,$2)',[a,f.actor])).rows[0].result,'restored');
    assert.equal(await count(),1);
    await f.db.query("select * from trash_pa_case($1,'other',$2)",[a,f.actor]);
    assert.equal((await f.db.query("select result from purge_pa_case($1,'FIXTURE-125',$2)",[a,b])).rows[0].result,'not_authorized');
    assert.equal(await count(),1);
    await f.db.exec('create table fixture_purge_blocker (inquiry_id uuid references pa_inquiries(id))');
    await f.db.query('insert into fixture_purge_blocker values ($1)',[a]);
    await assert.rejects(f.db.query("select * from purge_pa_case($1,'FIXTURE-125',$2)",[a,f.actor]));
    assert.equal(await count(),1);
    await f.db.exec('drop table fixture_purge_blocker');
    assert.equal((await f.db.query("select result from purge_pa_case($1,'FIXTURE-125',$2)",[a,f.actor])).rows[0].result,'purged');
    assert.equal(await count(),0);
    assert.equal((await f.db.query('select count(*)::int n from pa_case_appointments where inquiry_id=$1',[b])).rows[0].n,1);
  }finally{await f.db.close();}
}

async function browserTest(){
  const {caseCalendar,caseColor}=await import('../pa-ui/js/case-calendar.mjs');
  const overlap=caseCalendar([{...cases[0],event_date:'2026-12-16'},{...cases[1],event_date:'2026-12-16'},cases[2]],'2026-12',appointments);
  assert.equal(overlap.entries.get('2026-12-16').length,4);
  assert.equal(overlap.entries.get('2026-12-16').filter(row=>row.kind==='event').length,2);
  assert.equal(overlap.entries.get('2026-12-16').filter(row=>row.kind==='appointment').length,2);
  assert.equal(caseColor(a),caseColor(a));
  assert.equal(new Set([a,b,c].map(caseColor)).size,3);
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    const json=value=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
    if(url.pathname==='/fixture-appointments'){
      if(req.method==='GET')return json(appointments);
      let body='';for await(const part of req)body+=part;
      const input=JSON.parse(body);
      if(req.method==='DELETE'){appointments=appointments.filter(x=>x.id!==input.id);return json({ok:true});}
      saveCalls++;await new Promise(resolve=>setTimeout(resolve,500));
      const saved={...input.appointment,start_time:input.appointment.start_time||null,end_time:input.appointment.end_time||null,inquiry_id:input.caseId,id:input.previous?.id||`fixture-${++nextId}`,updated_at:String(Date.now())};
      appointments=appointments.filter(x=>x.id!==saved.id).concat(saved);return json(saved);
    }
    if(url.pathname==='/pa-ui/js/integration.mjs'){
      res.setHeader('content-type','text/javascript');return res.end(`
      const session={user:{id:'fixture-owner'},access_token:'fixture',expires_at:9999999999};
      export const workspaceAuth={restore:async()=>session,current:async()=>session,subscribe(){}};
      export const readUrl=p=>'/fixture-read?path='+encodeURIComponent(p);
      export const legacyUrl=()=>'/fixture-legacy';
      export const readAppointments=async()=>fetch('/fixture-appointments').then(r=>r.json());
      export const saveAppointment=async input=>fetch('/fixture-appointments',{method:'POST',body:JSON.stringify(input)}).then(r=>r.json());
      export const deleteAppointment=async input=>fetch('/fixture-appointments',{method:'DELETE',body:JSON.stringify(input.appointment)}).then(r=>r.json());`);
    }
    if(url.pathname==='/fixture-read'){
      const route=url.searchParams.get('path');let result=[];
      if(route==='/data/cases')result={cases,progress:[]};
      else if(route.startsWith('/data/commercial/'))result={estimates:[],offers:[],billings:[]};
      else if(route.startsWith('/data/materials/'))result={cards:[],photos:[]};
      return json({ok:true,result});
    }
    if(url.pathname.startsWith('/api/')){res.writeHead(404);return res.end();}
    const file=path.resolve(root,'.'+decodeURIComponent(url.pathname));
    if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);return res.end();}
    res.setHeader('content-type',({'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.css':'text/css'})[path.extname(file)]||'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage({viewport:{width:1366,height:900},timezoneId:'Asia/Tokyo'});
    await page.addInitScript(()=>{const OriginalDate=Date;const fixed=OriginalDate.parse('2026-12-07T00:00:00+09:00');window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
    await page.goto(`http://127.0.0.1:${server.address().port}/pa-admin.html?case=${a}`);
    const calendar=page.locator('#case-calendar-host');
    await calendar.getByText('2026年 12月',{exact:true}).waitFor();
    const caseRows=page.locator('#case-list [data-case]');
    await caseRows.filter({hasText:'事前打ち合わせ'}).waitFor();
    assert.equal(await caseRows.filter({hasText:'事前打ち合わせ'}).count(),1);
    assert.equal(await caseRows.count(),5);
    await calendar.getByRole('button',{name:'2026-12-18 0件'}).click();
    await page.waitForTimeout(300);assert.equal(await calendar.locator('.calendar-cases:visible').count(),0);
    await calendar.getByRole('button',{name:'2026-12-18 0件'}).dblclick();
    assert.equal(await page.locator('#appointment-form [name="appointment_date"]').inputValue(),'2026-12-18');
    await page.locator('[data-appointment-cancel]').click();
    await calendar.getByRole('button',{name:'2026-12-16 2件'}).click();
    await calendar.getByText('事前打ち合わせ',{exact:false}).waitFor();
    assert.equal(await calendar.getByText('現地調査',{exact:false}).count(),1);
    // PAUI-122/132 preserves original text rather than replacing amounts.
    await calendar.getByText('現地調査 12,000円',{exact:false}).waitFor();
    assert(!((await calendar.innerText()).includes('金額非表示')));
    await calendar.getByRole('button',{name:/メイクイベント 事前打ち合わせ/}).dblclick();
    const form=page.locator('#appointment-form');await form.waitFor();
    assert.equal(await form.locator('[name="start_time"]').inputValue(),'10:00');
    await form.locator('[name="start_time"]').fill('11:00');await form.getByRole('button',{name:'保存'}).click();
    await page.getByRole('button',{name:'日程',exact:true}).click();
    assert(await page.locator('#appointment-form [type="submit"]').isDisabled());
    await page.locator('#appointment-form').dispatchEvent('submit');
    await page.locator('#detail-card').getByText('11:00',{exact:false}).first().waitFor();
    assert.equal(appointments.find(x=>x.inquiry_id===a).start_time,'11:00');
    await caseRows.filter({hasText:'事前打ち合わせ'}).getByText(/11:00/).waitFor();
    assert.equal(saveCalls,1);
    await page.reload();await calendar.getByText('2026年 12月',{exact:true}).waitFor();
    await calendar.getByRole('button',{name:'2026-12-16 2件'}).click();
    await calendar.getByText('11:00 事前打ち合わせ').waitFor();
    await page.locator('#detail-card').click();
    assert.equal(await calendar.locator('.calendar-cases:visible').count(),0);
    await page.getByRole('button',{name:'日程',exact:true}).click();
    await page.locator('[data-appointment-edit]').first().click();
    await page.locator('#appointment-form [data-appointment-delete]').click();
    await page.getByRole('button',{name:'この予定を削除する'}).click();
    await page.waitForFunction(()=>!document.querySelector('[data-appointment-delete]'));
    assert.equal(appointments.some(x=>x.inquiry_id===a),false);
    assert.equal(await caseRows.filter({hasText:'事前打ち合わせ'}).count(),0);
    await calendar.getByRole('button',{name:'2026-12-18 0件'}).click();
    await page.waitForTimeout(300);
    await page.locator('[data-appointment-new]').click();
    assert.equal(await page.locator('#appointment-form [name="appointment_date"]').inputValue(),'2026-12-18');
    await page.locator('#appointment-form [name="title"]').fill('新規予定');
    await page.locator('#appointment-form [name="start_time"]').fill('14:00');
    await page.locator('#appointment-form [name="location"]').fill('会場');
    await page.locator('#appointment-form [name="memo"]').fill('架空のメモ');
    await page.locator('#appointment-form').getByRole('button',{name:'保存'}).click();
    await page.locator('#detail-card').getByText('新規予定').waitFor();
    assert.equal(appointments.find(x=>x.inquiry_id===a).appointment_date,'2026-12-18');
    assert.equal(appointments.find(x=>x.inquiry_id===a).memo,'架空のメモ');
    await caseRows.filter({hasText:'新規予定'}).waitFor();
    for(const [title,start,end] of [['未定予定','',''],['開始のみ','08:00',''],['終了のみ','','12:00'],['両方指定','09:00','10:00']]){
      await page.locator('[data-appointment-new]').click();
      const edit=page.locator('#appointment-form');
      await edit.locator('[name="title"]').fill(title);
      await edit.locator('[name="start_time"]').fill(start);
      await edit.locator('[name="end_time"]').fill(end);
      await edit.getByRole('button',{name:'保存'}).click();
      await page.locator('#detail-card').getByText(title,{exact:false}).first().waitFor();
      const saved=appointments.find(x=>x.title===title);
      assert.equal(saved.start_time,start||null);assert.equal(saved.end_time,end||null);
    }
    await page.reload();await calendar.getByText('2026年 12月',{exact:true}).waitFor();
    await page.getByRole('button',{name:'日程',exact:true}).click();
    await page.locator('#detail-card').getByText('時刻未定',{exact:false}).first().waitFor();
    assert(appointments.some(x=>x.title==='終了のみ'&&x.start_time===null&&x.end_time==='12:00'));
    const unknownId=appointments.find(x=>x.title==='未定予定').id;
    for(const [start,end] of [['10:00','11:00'],['11:00','12:00'],['','']]){
      await page.locator(`[data-appointment-edit="${unknownId}"]`).click();
      const edit=page.locator('#appointment-form');
      await edit.locator('[name="start_time"]').fill(start);await edit.locator('[name="end_time"]').fill(end);
      await edit.getByRole('button',{name:'保存'}).click();
      await edit.waitFor({state:'detached'});
      await page.locator('#detail-card').getByText('未定予定',{exact:false}).first().waitFor();
      assert.equal(appointments.find(x=>x.id===unknownId).start_time,start||null);
      assert.equal(appointments.find(x=>x.id===unknownId).end_time,end||null);
    }
    await page.locator(`[data-appointment-edit="${unknownId}"]`).click();
    await page.locator('#appointment-form [name="start_time"]').fill('15:00');
    await page.locator('#appointment-form [name="end_time"]').fill('14:00');
    const previousCalls=saveCalls;
    await page.locator('#appointment-form').getByRole('button',{name:'保存'}).click();
    await page.locator('#appointment-status').getByText('終了時間は開始時間以降にしてください。').waitFor();
    assert.equal(saveCalls,previousCalls);
    await page.locator('[data-appointment-cancel]').click();
    await calendar.getByRole('button',{name:'2026-12-18 5件'}).click();
    await calendar.getByText('開始のみ',{exact:false}).waitFor();
    const entries=await calendar.locator('.calendar-cases').innerText();
    assert(entries.indexOf('開始のみ')<entries.indexOf('両方指定'));
    assert(entries.indexOf('両方指定')<entries.indexOf('未定予定'));
    appointments=appointments.filter(x=>!['未定予定','開始のみ','終了のみ','両方指定'].includes(x.title));
    await page.reload();await calendar.getByText('2026年 12月',{exact:true}).waitFor();
    for(const theme of ['dark','console','light']){
      await page.locator('#desk-skin').selectOption(theme);
      const event=calendar.getByRole('button',{name:'2026-12-26 1件'});
      assert.equal(await event.evaluate(node=>getComputedStyle(node).color),'rgb(255, 255, 255)');
      assert.equal(await calendar.getByRole('button',{name:'2026-12-13 0件'}).evaluate(node=>getComputedStyle(node).color),'rgb(229, 57, 53)');
    }
    await page.setViewportSize({width:390,height:844});
    await page.locator('#mobile-case-list').click();
    assert(await calendar.evaluate(node=>node.getBoundingClientRect().width<=innerWidth));
    const mobileDay=calendar.getByRole('button',{name:'2026-12-09 0件'});
    await mobileDay.focus();await page.keyboard.press('Enter');await page.waitForTimeout(300);
    await page.locator('#mobile-case-close').click();await page.locator('[data-appointment-new]').click();
    assert.equal(await page.locator('#appointment-form [name="appointment_date"]').inputValue(),'2026-12-09');
    await page.locator('[data-appointment-cancel]').click();
    await page.goto(`http://127.0.0.1:${server.address().port}/pa-admin.html`);
    await page.locator('#mobile-case-list').click();
    await calendar.getByRole('button',{name:'2026-12-18 1件'}).dblclick();
    assert.equal(await page.locator('#mobile-case-list').getAttribute('aria-expanded'),'false');
    await page.locator('#appointment-case-choice').selectOption(c);
    await page.locator('#appointment-form').waitFor();
    assert.equal(await page.locator('#appointment-form [name="appointment_date"]').inputValue(),'2026-12-18');
    assert.deepEqual(errors,[]);
  }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
(async()=>{await database();await caseLifecycle();await browserTest();console.log('PASS PAUI-125 appointments database and browser');})().catch(error=>{console.error(error);process.exitCode=1;});
