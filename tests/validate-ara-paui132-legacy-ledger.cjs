'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
execFileSync(process.execPath,[path.join(__dirname,'validate-pa-est-004-r1-db.cjs')],{
  env:process.env,stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[path.join(__dirname,'validate-pa-est-004-r1-db.cjs')],{
  env:{...process.env,PAUI133_GUARD_BEFORE_CLOSE:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[path.join(__dirname,'validate-pa-est-004-r1-db.cjs')],{
  env:{...process.env,PAUI133_LEGACY_SETTLEMENT_REVIEW:'1'},stdio:'inherit',timeout:120000
});
console.log('PAUI-132 historical ledger migration regression PASS');
