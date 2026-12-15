'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
for(const file of ['paui133-estimate-service.cjs','paui133-invoice-service.cjs'])
  execFileSync(process.execPath,[path.join(__dirname,file)],{env:process.env,stdio:'inherit',timeout:120000});
execFileSync(process.execPath,[path.join(__dirname,'paui133-invoice-service.cjs')],{
  env:{...process.env,PAUI133_INVOICE_UNKNOWN:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[path.join(__dirname,'paui133-estimate-service.cjs')],{
  env:{...process.env,PAUI133_ESTIMATE_STALE_COMPETITOR:'1'},stdio:'inherit',timeout:120000
});
for(const parallel of [false,true])
  execFileSync(process.execPath,[path.join(__dirname,'paui132-draft-issue.cjs')],{
    env:{...process.env,PAUI132_COMPETING_FORMAL_PREVIEW:'1',...(parallel?{PAUI132_FORMAL_PARALLEL:'1'}:{})},stdio:'inherit',timeout:120000
  });
execFileSync(process.execPath,[path.join(__dirname,'paui132-draft-issue.cjs')],{
  env:{...process.env,PAUI132_COMPETING_FORMAL_PREVIEW:'1',PAUI132_FORMAL_REVOKED_STALE:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[path.join(__dirname,'paui132-draft-issue.cjs')],{
  env:{...process.env,PAUI132_FORMAL_REVOKE_INFLIGHT:'1'},stdio:'inherit',timeout:120000
});
