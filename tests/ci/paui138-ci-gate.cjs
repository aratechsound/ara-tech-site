'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
// The historical suite remains in the repository. These mandatory validators
// retain its applicable safety boundaries under the PAUI-133/138 workflow.
const REQUIRED=Object.freeze([
 'validate-ara-paui132-confirmation-preview.cjs',
 'validate-ara-paui095-full-browser.cjs',
 'validate-ara-paui132-legacy-ledger.cjs',
 'validate-ara-paui132-legacy-evidence.cjs',
 'validate-ara-paui132-legacy-settlement-hold.cjs',
 'validate-ara-paui132-legacy-contract.cjs',
 'validate-ara-paui132-legacy-http.cjs',
 'validate-ara-paui132-legacy-progress.cjs',
 'validate-ara-paui132-overpay-history.cjs',
 'validate-ara-paui132-atomic.cjs',
 'validate-ara-paui132-outbox.cjs',
 'validate-ara-paui132-drafts.cjs',
 'validate-ara-paui133-commercial-preview-binding.cjs',
 'validate-ara-paui138-ci-gate.cjs'
]);
function verify({head,range,results}){
 if(!/^[a-f0-9]{40}$/u.test(head)||range?.target!==head)throw Error('candidate_identity_mismatch');
 if(!Array.isArray(results))throw Error('validator_results_missing');
 for(const name of REQUIRED){
  const matches=results.filter(item=>item.name===name);
  if(matches.length!==1||matches[0].passed!==true||matches[0].exit_code!==0||matches[0].signal!=null||matches[0].error!=null)
   throw Error(`required_validator_not_passed: ${name}`);
 }
 return {candidate_commit:head,required_validators:REQUIRED,legacy_full_suite:'NOT_RUN_ON_CURRENT_CANDIDATE',status:'PASS'};
}
function main(){
 const output='/workspace/outputs',head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
 execFileSync('git',['diff','--exit-code','HEAD','--'],{stdio:'ignore'});
 const range=JSON.parse(fs.readFileSync(path.join(output,'WHITESPACE_RANGE.json'),'utf8'));
 const result=JSON.parse(fs.readFileSync(path.join(output,'VALIDATOR_RESULTS.json'),'utf8'));
 const verified=verify({head,range,results:result.results});
 const fixture=JSON.parse(fs.readFileSync(path.join(output,'RETAINED_PA_FIXTURE.json'),'utf8'));
 if(fixture.candidate!==head||result.results.filter(r=>REQUIRED.includes(r.name)).some(r=>r.scope!=='retained-pa-fixture'))throw Error('fixture_identity_mismatch');
 verified.scope='retained-pa-fixture';
 verified.fixture=fixture;
 fs.writeFileSync(path.join(output,'PAUI138_CI_COVERAGE.json'),JSON.stringify(verified,null,2)+'\n');
 console.log('PAUI-138 retained workflow compatibility gate PASS on isolated fixture');
}
module.exports={REQUIRED,verify};
if(require.main===module){try{main();}catch(error){console.error('PAUI-138 gate FAIL:',error.message);process.exitCode=1;}}
