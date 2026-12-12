'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../js/pa-admin.js'),'utf8');
const match=source.match(/const sendCommercialComposer = async \(snapshot\) => \{([\s\S]*?)\n\};\s*\n\s*const sendGmailReply/u);
assert(match,'legacy commercial composer definition must remain identifiable');
async function main(){
 for(const context of [null,{caseId:'other-case'}]){
  let calls=0;
  const box={getCommercialDraftContext:()=>context,callCommercialApi:async()=>{calls++;throw Error('unexpected API');},$:()=>{throw Error('unexpected DOM access');}};
  vm.createContext(box);
  vm.runInContext(`const sendCommercialComposer = async (snapshot) => {${match[1]}\n}; this.sendCommercialComposer=sendCommercialComposer;`,box);
  await assert.rejects(box.sendCommercialComposer({inquiryId:'expected-case',mode:'estimate_submission'}),/commercial_state_changed/u);
  assert.equal(calls,0);
 }
 console.log('PAUI-132 legacy estimate composer requires same-case context: PASS');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
