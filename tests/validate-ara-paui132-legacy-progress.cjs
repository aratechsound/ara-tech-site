'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
execFileSync(process.execPath,[path.join(__dirname,'validate-pa-release-remediation.cjs')],{
  env:process.env,stdio:'inherit',timeout:120000
});
console.log('PAUI-132 retained legacy progress regression PASS');
