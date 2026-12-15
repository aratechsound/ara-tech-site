'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
execFileSync(process.execPath,[path.join(__dirname,'paui133-payment-basis.cjs')],{
 env:{...process.env,PAUI133_CLOSE:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[path.join(__dirname,'paui133-payment-basis.cjs')],{
 env:{...process.env,PAUI133_CLOSE:'1',PAUI133_MISMATCHED_LEGACY_HOLD:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[path.join(__dirname,'paui133-close-no-payment.cjs')],{
 env:{...process.env,PAUI133_LEGACY_HOLD_NO_PAYMENT:'1'},stdio:'inherit',timeout:120000
});
console.log('PAUI-132 unresolved legacy settlement blocks completion: PASS');
