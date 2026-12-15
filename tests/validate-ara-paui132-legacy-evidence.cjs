'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
for(const mode of ['1','payment'])execFileSync(process.execPath,[path.join(__dirname,'paui133-existing-payment.cjs')],{
 env:{...process.env,PAUI133_POST_CONFIRM_CORRECTION:mode},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[path.join(__dirname,'paui133-existing-payment.cjs')],{
 env:{...process.env,PAUI133_PRIOR_PAYMENT_INVOICE:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[path.join(__dirname,'paui133-existing-payment.cjs')],{
 env:{...process.env,PAUI133_POST_CONFIRM_CORRECTION:'1',PAUI133_LATE_AFTER_CLOSE:'1'},stdio:'inherit',timeout:120000
});
console.log('PAUI-132 legacy evidence invalidates prior confirmation: PASS');
