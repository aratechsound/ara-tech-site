'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
for(const name of ['paui133-list-summary.cjs','paui133-legacy-fixture-schema.cjs'])
 execFileSync(process.execPath,[path.join(__dirname,name)],{env:process.env,stdio:'inherit',timeout:120000});
console.log('PAUI-132 payment list review consistency: PASS');
