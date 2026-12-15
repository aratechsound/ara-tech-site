'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const scenario=path.join(__dirname,'browser','paui132-confirmation-e2e.cjs');
// Component fixtures supply synthetic identity, summary, privacy and provider.
for(const [amount,afterInvoice] of [['0',false],['-10000',false],['10000',true]]){
  const env={...process.env,PAUI132_DESK:'1',PAUI132_RECOVERY_ACTIVE:'1',
    PAUI132_RECOVERY_ACCEPTED:'1',PAUI132_CHANGE_UI:'1',PAUI132_CHANGE_AMOUNT:amount,
    ...(afterInvoice?{PAUI132_AFTER_INVOICE:'1'}:{})};
  execFileSync(process.execPath,[scenario],{env,stdio:'inherit',timeout:120000});
}
console.log('PAUI-132 isolated desk signed changes and revised invoice PASS');
