'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const REQUIRED=Object.freeze([
 'dedicated-security','case-desk-current','patch-whitespace','whitespace-range-tests',
 'validate-ara-20260724-010.cjs','validate-ara-paui138-ci-gate.cjs',
 'validate-ara-wks001-api-publish.cjs',
 'validate-ara-wks025-publication.cjs',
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
 if(result.results.some(r=>r.scope!=='production-candidate'||!r.passed))throw Error('wrong_candidate_scope');
 verified.scope='production-candidate';
 fs.writeFileSync(path.join(output,'PAUI138_CI_COVERAGE.json'),JSON.stringify(verified,null,2)+'\n');
 console.log('PAUI-138 current deployment gate PASS on isolated fixture');
}
module.exports={REQUIRED,verify};
if(require.main===module){try{main();}catch(error){console.error('PAUI-138 gate FAIL:',error.message);process.exitCode=1;}}
