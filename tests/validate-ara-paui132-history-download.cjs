'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const scenario=path.join(__dirname,'browser','paui095-intake-first-reply.cjs');
const env={...process.env,PAUI132_HISTORY_FIXTURE:'1',...(process.platform==='linux'?{LC_ALL:'C.UTF-8'}:{})};
execFileSync(process.execPath,[scenario,'--paui133','--paui132-history-check'],{env,stdio:'inherit',timeout:120000});
console.log('PAUI-132 isolated sent history and original downloads PASS');
