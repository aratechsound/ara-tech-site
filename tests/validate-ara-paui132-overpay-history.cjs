'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
execFileSync(process.execPath,[path.join(__dirname,'paui133-existing-payment.cjs')],{
  env:{...process.env,PAUI133_OVERPAY_HISTORY:'1'},stdio:'inherit',timeout:120000
});
console.log('PAUI-132 overpayment history requires review: PASS');
