import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../../js/supabase-config.js';
import {AUTH_OPTIONS,createWorkspaceAuth} from './auth-session.mjs';
import {saveCaseBasics} from './case-basics.mjs';
import {manualIntakeRequest} from './manual-intake.mjs';
const client=createClient(SUPABASE_URL,SUPABASE_ANON_KEY,{auth:AUTH_OPTIONS});
export const workspaceAuth=createWorkspaceAuth(client);
export async function updateCaseBasics(input){
  const session=await workspaceAuth.restore();
  if(session?.user?.id!==input.ownerId)throw Error('login_required');
  return saveCaseBasics(client,input);
}
export async function requestManualIntake(input){
  const session=await workspaceAuth.restore();
  if(session?.user?.id!==input.ownerId)throw Error('login_required');
  return manualIntakeRequest(client,input);
}
export async function updateScheduleLink({ownerId,stillCurrent,input}){
  const session=await workspaceAuth.restore();
  if(session?.user?.id!==ownerId||!stillCurrent())throw Error('login_required');
  const {data,error}=await client.rpc('paui114_manage_schedule_link',input);
  if(error)throw Error(error.message||'schedule_readback_required');
  return data;
}
export async function readAppointments(ownerId){
  // Startup already verified the administrator. The query still uses the current
  // authenticated session and the table's administrator RLS policy.
  const session=await workspaceAuth.current();
  if(session?.user?.id!==ownerId)throw Error('login_required');
  const records=[];
  for(let offset=0;;offset+=500){
    const {data,error}=await client.from('pa_case_appointments').select('*')
      .order('appointment_date').order('start_time',{nullsFirst:false}).order('id').range(offset,offset+499);
    if(error||!Array.isArray(data))throw Error('appointments_read_failed');
    records.push(...data);
    if(data.length<500)return records;
  }
}
export async function saveAppointment({ownerId,stillCurrent,caseId,appointment,previous}){
  const session=await workspaceAuth.restore();
  if(session?.user?.id!==ownerId||!stillCurrent())throw Error('login_required');
  const values={title:appointment.title,appointment_date:appointment.appointment_date,
    start_time:appointment.start_time||null,end_time:appointment.end_time||null,
    location:appointment.location||null,memo:appointment.memo||null};
  const query=previous
    ? client.from('pa_case_appointments').update(values).eq('id',previous.id)
      .eq('inquiry_id',caseId).eq('updated_at',previous.updated_at)
    : client.from('pa_case_appointments').insert({...values,inquiry_id:caseId});
  const {data,error}=await query.select().maybeSingle();
  if(error||!data)throw Error('appointment_save_failed');
  return data;
}
export async function deleteAppointment({ownerId,stillCurrent,caseId,appointment}){
  const session=await workspaceAuth.restore();
  if(session?.user?.id!==ownerId||!stillCurrent())throw Error('login_required');
  const {data,error}=await client.from('pa_case_appointments').delete().eq('id',appointment.id)
    .eq('inquiry_id',caseId).eq('updated_at',appointment.updated_at).select('id').maybeSingle();
  if(error||!data)throw Error('appointment_delete_failed');
}
export function readUrl(path){
  if(path==='/data/desk-commercial-summary')return '/api/pa-mail?surface=commercial&view=summary';
  const caseId=/^\/data\/desk-commercial-case\/([a-f0-9-]{36})$/iu.exec(path)?.[1];
  if(caseId)return '/api/pa-mail?'+new URLSearchParams({surface:'commercial',view:'case',case_id:caseId});
  const sent=/^\/data\/sent-commercial\/([a-f0-9-]{36})\/([a-f0-9-]{36})(?:\/(\d{1,2}))?$/iu.exec(path);
  if(sent)return '/api/pa-mail?'+new URLSearchParams({surface:'commercial',view:'sent-commercial',case_id:sent[1],job_id:sent[2],...(sent[3]!==undefined&&{attachment:sent[3]})});
  const archive=/^\/data\/archived-confirmation\/([a-f0-9-]{36})\/([a-f0-9-]{36})\/([1-9][0-9]*)\/(issued|accepted)$/iu.exec(path);
  if(archive)return '/api/pa-mail?'+new URLSearchParams({surface:'commercial',view:'archived-confirmation',case_id:archive[1],offer_id:archive[2],version:archive[3],copy:archive[4]});
  if(!path.startsWith('/data/'))throw Error('read_route_refused');
  return '/api/pa-workspace-read?path='+encodeURIComponent(path);
}
export function legacyUrl(caseId){if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(caseId||''))throw Error('invalid_case');return '/pa-admin-legacy.html?case='+encodeURIComponent(caseId);}
