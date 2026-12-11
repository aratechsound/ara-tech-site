'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const env=process.platform==='linux'?{...process.env,LC_ALL:'C.UTF-8'}:process.env;
for(const flag of ['--paui132-requester-intake','--paui132-requester-payer'])
  execFileSync(process.execPath,[path.join(__dirname,'browser','paui095-intake-first-reply.cjs'),
    '--paui133','--paui114-form=390',flag],{env,stdio:'inherit',timeout:120000});
console.log('PAUI-132 requester intake browser regression PASS');
