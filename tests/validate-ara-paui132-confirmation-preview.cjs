'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'paui132-preview-'));
execFileSync(process.execPath,[path.join(__dirname,'browser','pa-est-006-preview.cjs')],{
 env:{...process.env,PAUI132_PREVIEW_REGRESSION_ONLY:'1',PA_EST_006_OUTPUT_DIR:output},stdio:'inherit',timeout:180000
});
console.log('PAUI-132 confirmation preview portion verified; full historical test remains separate');
