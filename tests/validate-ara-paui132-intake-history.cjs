'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const scenario=path.join(__dirname,'browser','paui095-intake-first-reply.cjs');
const env={...process.env,...(process.platform==='linux'?{LC_ALL:'C.UTF-8'}:{})};
for(const width of [1440,390])execFileSync(process.execPath,[scenario,'--paui133',`--paui114=${width}`],{env,stdio:'inherit',timeout:120000});
console.log('PAUI-132 isolated verified intake attachments and owner session PASS');
