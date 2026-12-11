'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
execFileSync(process.execPath,[path.join(__dirname,'validate-pa-est-004-r1-http.cjs')],{
  env:process.env,stdio:'inherit',timeout:120000
});
console.log('PAUI-132 retained legacy HTTP recovery regression PASS');
