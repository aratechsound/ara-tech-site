'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
for(const file of ['paui133-candidate-migration-set.cjs','paui132-attachment-storage.cjs','paui132-issue-atomic.cjs',
  'paui132-confirmation-draft.cjs','paui132-draft-preview.cjs','paui133-signed-change-candidate.cjs'])
  execFileSync(process.execPath,[path.join(__dirname,file)],{env:process.env,stdio:'inherit',timeout:120000});
console.log('PAUI-132 candidate migration and atomic confirmation regressions PASS');
