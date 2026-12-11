'use strict';
const path=require('node:path');
const {execFileSync}=require('node:child_process');
// The retained EMP001 URL/HTTP tests assert pre-EMP017 behavior and are not
// equivalent to these current tests; their failures are documented separately.
for(const file of ['validate-emp001-staff.cjs','validate-emp017-redisplay.cjs','validate-emp017-http.cjs','validate-emp001-locale-qr.mjs'])
  execFileSync(process.execPath,[path.join(__dirname,file)],{env:process.env,stdio:'inherit',timeout:120000});
console.log('PAUI-132 staff portal isolated regressions PASS');
