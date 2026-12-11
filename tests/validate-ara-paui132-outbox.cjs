'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
for(const file of ['paui132-estimate-outbox.cjs','paui133-invoice-outbox.cjs'])
  execFileSync(process.execPath,[path.join(__dirname,file)],{env:process.env,stdio:'inherit',timeout:120000});
console.log('PAUI-132 estimate and invoice outbox regression PASS');
