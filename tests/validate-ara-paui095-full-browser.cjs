const path = require('node:path');
const { execFileSync } = require('node:child_process');

const scenario = path.join(__dirname, 'browser', 'paui095-intake-first-reply.cjs');
// The container's LC_ALL=C is for deterministic shell sorting. Chromium needs
// a UTF-8 filename locale to test the same download names as the desktop.
const env = process.platform === 'linux' ? { ...process.env, LC_ALL: 'C.UTF-8' } : process.env;
// PAUI-133 replaces the legacy settlement/close flow with explicit payment
// basis confirmation and a separate business-close operation. The historical
// scenario remains in the source for targeted compatibility investigation.
for (const args of [['--paui133'], ['--paui133','--no-separate-invoice']]) {
  execFileSync(process.execPath, [scenario, ...args], { env, stdio: 'inherit', timeout: 120000 });
}
for (const test of ['paui133-legacy-close-guard.cjs','paui133-payment-basis.cjs'])
  execFileSync(process.execPath,[path.join(__dirname,test)],{env,stdio:'inherit',timeout:120000});
console.log('PAUI-133 isolated browser intake-to-close PASS for invoice and estimate bases');
