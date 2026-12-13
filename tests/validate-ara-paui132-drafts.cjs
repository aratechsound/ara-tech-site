'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const scenario=path.join(__dirname,'browser','paui132-confirmation-e2e.cjs');
for(const estimate of [false,true])
  execFileSync(process.execPath,[scenario],{
    env:{...process.env,PAUI132_DESK:'1',PAUI132_RELOAD:'1',...(estimate?{PAUI133_ESTIMATE:'1'}:{})},
    stdio:'inherit',timeout:120000
  });
execFileSync(process.execPath,[scenario],{
  env:{...process.env,PAUI132_DESK:'1',PAUI132_CASE_SWITCH:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[scenario],{
  env:{...process.env,PAUI132_DESK:'1',PAUI132_DELAYED_PREVIEW:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[scenario],{
  env:{...process.env,PAUI132_DESK:'1',PAUI132_ABORT_PREVIEW:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[scenario],{
  env:{...process.env,PAUI132_DESK:'1',PAUI132_AUTH_DENIED_PREVIEW:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[scenario],{
  env:{...process.env,PAUI132_DESK:'1',PAUI132_AUTH_DENIED_SEND:'1'},stdio:'inherit',timeout:120000
});
for(const closeFirst of [false,true])
  execFileSync(process.execPath,[path.join(__dirname,'browser','paui145-invoice-auth.cjs')],{
    env:{...process.env,...(closeFirst?{PAUI145_CLOSE_BEFORE_SIGNOUT:'1'}:{})},stdio:'inherit',timeout:120000
  });
console.log('PAUI-132 formal and estimate draft reload PASS');
