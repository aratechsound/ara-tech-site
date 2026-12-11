'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const scenario=path.join(__dirname,'browser','paui132-confirmation-e2e.cjs');
for(const flag of ['PAUI132_CAPACITY_EXACT','PAUI132_CAPACITY_TEST'])
  execFileSync(process.execPath,[scenario],{
    env:{...process.env,PAUI132_DESK:'1',[flag]:'1'},stdio:'inherit',timeout:120000
  });
execFileSync(process.execPath,[path.join(__dirname,'browser','paui133-payment-e2e.cjs')],{
  env:{...process.env,PAUI133_INVOICE_CAPACITY:'1'},stdio:'inherit',timeout:120000
});
console.log('PAUI-132 combined quote and attachment size boundary PASS');
