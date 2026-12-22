'use strict'
const assert=require('node:assert/strict')
async function probe(path){
 return fetch('https://casedesk.ara-tech.cc/'+path,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(15000)})
}
async function check(){
 const dead=await probe('api/records')
 assert.equal(dead.status,410)
 assert.match(dead.headers.get('cache-control'),/no-store/)
 assert.deepEqual(await dead.json(),{ok:false,code:'case_desk_moved'})
 for(const path of ['owner/','access.html']){
  const page=await probe(path)
  assert.equal(page.status,200)
  assert.match(await page.text(),path==='owner/'?/desk[.]js/:/access.*[.]js/)
 }
 console.log('Dedicated entry points and eleventh retired route verified')
}
check().catch(e=>{console.error(e.message);process.exitCode=1})
