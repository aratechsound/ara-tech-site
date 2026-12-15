'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
execFileSync(process.execPath,[path.join(__dirname,'validate-ara-paui023-browser.cjs')],{
  env:{...process.env,PAUI132_TAB_REVIEW:'1'},stdio:'inherit',timeout:120000
});
console.log('CASE DESK consolidated tab viewport regression PASS');
