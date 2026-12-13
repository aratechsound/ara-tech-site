'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const scenario=path.join(__dirname,'browser','paui132-confirmation-e2e.cjs');
for(const mode of ['current','active','accepted']){
  // The component harness supplies a synthetic summary for the accepted case;
  // the separate deskCase tests cover the real summary binding.
  const env={...process.env,PAUI132_DESK:'1',PAUI132_RECOVERY_CURRENT:'1',
    ...(mode!=='current'?{PAUI132_RECOVERY_ACTIVE:'1'}:{}),
    ...(mode==='accepted'?{PAUI132_RECOVERY_ACCEPTED:'1'}:{})};
  execFileSync(process.execPath,[scenario],{env,stdio:'inherit',timeout:120000});
}
console.log('PAUI-132 isolated desk estimate recovery modes PASS');
