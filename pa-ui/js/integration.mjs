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
export function readUrl(path){
  if(path==='/data/desk-commercial-summary')return '/api/pa-mail?surface=commercial&view=summary';
  const caseId=/^\/data\/desk-commercial-case\/([a-f0-9-]{36})$/iu.exec(path)?.[1];
  if(caseId)return '/api/pa-mail?'+new URLSearchParams({surface:'commercial',view:'case',case_id:caseId});
  if(!path.startsWith('/data/'))throw Error('read_route_refused');
  return '/api/pa-workspace-read?path='+encodeURIComponent(path);
}
export function legacyUrl(caseId){if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(caseId||''))throw Error('invalid_case');return '/pa-admin-legacy.html?case='+encodeURIComponent(caseId);}
