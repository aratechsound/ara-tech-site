'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
execFileSync(process.execPath,[path.join(__dirname,'paui133-existing-payment.cjs')],{
  env:{...process.env,PAUI133_OVERPAY_HISTORY:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[path.join(__dirname,'paui133-existing-payment.cjs')],{
  env:{...process.env,PAUI133_UNDERPAY_HISTORY:'1'},stdio:'inherit',timeout:120000
});
for(const overpay of [false,true])execFileSync(process.execPath,[path.join(__dirname,'browser','paui133-payment-e2e.cjs')],{
  env:{...process.env,PAUI133_LEGACY_HISTORY:'1',PAUI137_UNRESOLVED:'1',...(overpay?{PAUI137_OVERPAY:'1'}:{})},stdio:'inherit',timeout:120000
});
console.log('PAUI-132 unresolved overpayment and underpayment histories require review: PASS');
