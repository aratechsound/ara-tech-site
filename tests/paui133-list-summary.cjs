'use strict';
const assert=require('node:assert/strict');const {createService}=require('../api/_pa-commercial.cjs');
const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',unset='33333333-3333-4333-8333-333333333333';
process.env.SUPABASE_URL='https://fixture.invalid';process.env.SUPABASE_SERVICE_ROLE_KEY='fixture-only';
async function main(){let fail=false,legacyFail=false;
 const fetchImpl=async(url)=>{const u=new URL(url);assert.equal(u.host,'fixture.invalid');
  if(u.pathname.endsWith('/paui114_desk_commercial_summary'))return new Response(JSON.stringify(u.searchParams.has('inquiry_id')&&u.searchParams.get('inquiry_id').startsWith('gt.')?[]:[{inquiry_id:id},{inquiry_id:other},{inquiry_id:unset}]),{status:200});
  if(u.pathname.endsWith('/paui133_payment_basis_list'))return new Response(JSON.stringify(fail?{message:'failed'}:[{inquiry_id:id,status:'review',revision:2}]),{status:fail?503:200});
  if(u.pathname.endsWith('/paui133_legacy_payment_cases'))return new Response(JSON.stringify(legacyFail?{message:'failed'}:[{inquiry_id:other}]),{status:legacyFail?503:200});
  throw Error('unexpected network request');
 };
 const service=createService({fetchImpl});const rows=await service.deskSummaries();
 assert.equal(rows.find(x=>x.inquiry_id===id).payment_status,'review');assert.equal(rows.find(x=>x.inquiry_id===other).payment_status,'review');
 assert.equal(rows.find(x=>x.inquiry_id===unset).payment_status,'unset');
 fail=true;await assert.rejects(service.deskSummaries(),/service_unavailable/u);fail=false;
 legacyFail=true;await assert.rejects(service.deskSummaries(),/service_unavailable/u);console.log('PAUI-133 list summary: PASS');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
