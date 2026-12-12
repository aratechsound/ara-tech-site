'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
execFileSync(process.execPath,[path.join(__dirname,'paui133-payment-basis.cjs')],{
  env:{...process.env,PAUI133_INVOICE:'1'},stdio:'inherit',timeout:120000
});
