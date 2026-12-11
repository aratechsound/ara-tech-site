'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
for(const file of ['validate-pa-portal-management.cjs','validate-pa-portal-organizer.cjs','validate-pa-portal-candidates.cjs'])
  execFileSync(process.execPath,[path.join(__dirname,file)],{env:process.env,stdio:'inherit',timeout:120000});
console.log('PAUI-132 portal isolated database regressions PASS');
