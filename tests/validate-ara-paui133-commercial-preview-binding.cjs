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
