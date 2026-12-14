const path = require('node:path');
const { execFileSync } = require('node:child_process');

const scenario = path.join(__dirname, 'browser', 'paui095-intake-first-reply.cjs');
// The container's LC_ALL=C is for deterministic shell sorting. Chromium needs
// a UTF-8 filename locale to test the same download names as the desktop.
const env = process.platform === 'linux' ? { ...process.env, LC_ALL: 'C.UTF-8' } : process.env;
// PAUI-133 replaces the legacy settlement/close flow with explicit payment
// basis confirmation and a separate business-close operation. The historical
// scenario remains in the source for targeted compatibility investigation.
for (const args of [['--paui133'], ['--paui133','--no-separate-invoice'], ['--paui133','--legacy-dates'], ['--paui133','--paui134-read-race'], ['--paui133','--paui134-changed-to'], ['--paui133','--paui114-form=390','--paui134-separate-intake']]) {
  execFileSync(process.execPath, [scenario, ...args], { env, stdio: 'inherit', timeout: 120000 });
}
for(const extra of [[],['--paui137-missing-date'],['--paui137-missing-venue']])
  execFileSync(process.execPath,[scenario,'--paui133','--paui137-manual-commerce',...extra],{env,stdio:'inherit',timeout:120000});
execFileSync(process.execPath,[scenario,'--paui133','--paui137-invoice-mime'],{env,stdio:'inherit',timeout:120000});
for (const test of ['paui133-legacy-close-guard.cjs','paui133-payment-basis.cjs','paui133-existing-payment.cjs','paui134-invoice-dates.cjs'])
  execFileSync(process.execPath,[path.join(__dirname,test)],{env,stdio:'inherit',timeout:120000});
execFileSync(process.execPath,[path.join(__dirname,'browser','paui133-payment-ui.cjs')],{env,stdio:'inherit',timeout:120000});
execFileSync(process.execPath,[path.join(__dirname,'browser','paui133-payment-e2e.cjs')],{env,stdio:'inherit',timeout:120000});
execFileSync(process.execPath,[path.join(__dirname,'browser','paui133-payment-e2e.cjs')],{env:{...env,PAUI133_INVOICE_UNKNOWN_UI:'1'},stdio:'inherit',timeout:120000});
execFileSync(process.execPath,[path.join(__dirname,'browser','paui133-payment-e2e.cjs')],{env:{...env,PAUI133_INVOICE_UNKNOWN_UI:'1',PAUI133_INVOICE_DELAYED_CLOSE:'1'},stdio:'inherit',timeout:120000});
execFileSync(process.execPath,[path.join(__dirname,'browser','paui133-payment-e2e.cjs')],{env:{...env,PAUI133_PREQUEUE_CLOSE_RACE:'1'},stdio:'inherit',timeout:120000});
execFileSync(process.execPath,[path.join(__dirname,'browser','paui133-payment-e2e.cjs')],{env:{...env,PAUI133_LEGACY_HISTORY:'1'},stdio:'inherit',timeout:120000});
execFileSync(process.execPath,[path.join(__dirname,'browser','paui133-payment-e2e.cjs')],{env:{...env,PAUI133_LEGACY_HISTORY:'1',PAUI133_LATE_LEGACY_REVIEW:'1'},stdio:'inherit',timeout:120000});
execFileSync(process.execPath,[path.join(__dirname,'browser','paui133-payment-e2e.cjs')],{env:{...env,PAUI133_LEGACY_HISTORY:'1',PAUI133_LATE_LEGACY_REVIEW:'1',PAUI133_LATE_AFTER_CLOSE:'1'},stdio:'inherit',timeout:120000});
execFileSync(process.execPath,[path.join(__dirname,'browser','paui133-payment-e2e.cjs')],{env:{...env,PAUI133_LEGACY_HISTORY:'1',PAUI133_CLOSED_CANCEL:'1'},stdio:'inherit',timeout:120000});
execFileSync(process.execPath,[path.join(__dirname,'browser','paui133-payment-e2e.cjs')],{env:{...env,PAUI133_LEGACY_HISTORY:'1',PAUI133_MISMATCHED_LEGACY_HOLD:'1'},stdio:'inherit',timeout:120000});
for(const receiptMode of ['sent','unknown','failed'])
  execFileSync(process.execPath,[path.join(__dirname,'paui132-draft-issue.cjs')],{
    env:{...env,PAUI132_PROVIDER_TEST:'1',...(receiptMode==='unknown'?{PAUI132_RECEIPT_UNKNOWN:'1'}:{}),...(receiptMode==='failed'?{PAUI132_RECEIPT_FAILURE:'1'}:{})},stdio:'inherit',timeout:120000
  });
for(const flag of ['PAUI132_REVOKE_TEST','PAUI132_EXPIRY_TEST','PAUI132_REISSUE_TEST','PAUI132_CLOSED_PREFLIGHT','PAUI132_ADMIN_REVOKE_PREFLIGHT','PAUI162_DOCUMENT_PREVIEW'])
  execFileSync(process.execPath,[path.join(__dirname,'paui132-draft-issue.cjs')],{
    env:{...env,[flag]:'1'},stdio:'inherit',timeout:120000
  });
for(const flag of ['PAUI132_ATTACHMENT_EDIT','PAUI132_REAL_PDF_IMAGE'])
  execFileSync(process.execPath,[path.join(__dirname,'browser','paui132-confirmation-e2e.cjs')],{
    env:{...env,PAUI132_DESK:'1',[flag]:'1'},stdio:'inherit',timeout:120000
  });
for(const revoked of [false,true])
  execFileSync(process.execPath,[path.join(__dirname,'browser','paui132-confirmation-e2e.cjs')],{
    env:{...env,PAUI132_DESK:'1',PAUI132_FORMAL_TWO_TABS:'1',...(revoked?{PAUI132_FORMAL_TWO_TABS_REVOKE:'1'}:{})},stdio:'inherit',timeout:120000
  });
execFileSync(process.execPath,[path.join(__dirname,'browser','paui132-confirmation-e2e.cjs')],{
  env:{...env,PAUI132_DESK:'1',PAUI133_ESTIMATE:'1',PAUI133_ESTIMATE_UNKNOWN:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[path.join(__dirname,'browser','paui132-confirmation-e2e.cjs')],{
  env:{...env,PAUI132_DESK:'1',PAUI133_ESTIMATE:'1',PAUI133_ESTIMATE_REVISION:'1',PAUI132_REVISED_FORMAL:'1',PAUI132_REISSUE_BROWSER:'1'},stdio:'inherit',timeout:120000
});
execFileSync(process.execPath,[path.join(__dirname,'browser','paui132-confirmation-e2e.cjs')],{
  env:{...env,PAUI132_DESK:'1',PAUI132_MANUAL_CASE:'1',PAUI132_NEW_ESTIMATE:'1'},stdio:'inherit',timeout:120000
});
console.log('PAUI-133 isolated browser intake-to-close PASS for invoice and estimate bases');
