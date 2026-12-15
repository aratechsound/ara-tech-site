'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
for(const file of ['validate-pa-est-004-r1-http.cjs','validate-pa-est-007r4-fix1.cjs'])
  execFileSync(process.execPath,[path.join(__dirname,file)],{env:process.env,stdio:'inherit',timeout:120000});
console.log('PAUI-132 retained legacy HTTP recovery regression PASS');
