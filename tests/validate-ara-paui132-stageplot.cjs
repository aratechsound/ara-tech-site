'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
for(const test of ['validate-pa-stage-plot-phase1a.cjs','validate-pa-stage-plot-phase1d.mjs'])
  execFileSync(process.execPath,[path.join(__dirname,test)],{env:process.env,stdio:'inherit',timeout:120000});
console.log('PAUI-132 Stage Plot storage and compatibility PASS');
