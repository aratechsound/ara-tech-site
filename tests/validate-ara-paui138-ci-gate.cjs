'use strict';
const assert=require('node:assert/strict'),{REQUIRED,verify}=require('./ci/paui138-ci-gate.cjs');
const head='a'.repeat(40),range={target:head};
const results=REQUIRED.map(name=>({name,passed:true,exit_code:0,signal:null,error:null}));
assert.equal(verify({head,range,results}).status,'PASS');
assert.throws(()=>verify({head,range:{target:'b'.repeat(40)},results}),/candidate_identity_mismatch/u);
for(const name of REQUIRED){
 assert.throws(()=>verify({head,range,results:results.filter(item=>item.name!==name)}),/required_validator_not_passed/u);
 assert.throws(()=>verify({head,range,results:results.map(item=>item.name===name?{...item,passed:false}:item)}),/required_validator_not_passed/u);
 assert.throws(()=>verify({head,range,results:[...results,results.find(item=>item.name===name)]}),/required_validator_not_passed/u);
}
assert.throws(()=>verify({head,range,results:results.map((item,index)=>index?item:{...item,exit_code:1})}),/required_validator_not_passed/u);
console.log('PAUI-138 CI coverage gate rejects missing, failed, duplicated and wrong-candidate evidence: PASS');
