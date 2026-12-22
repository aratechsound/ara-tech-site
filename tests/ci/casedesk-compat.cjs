'use strict'
// Build a disposable copy only inside the network-isolated CI container.
// Never replace the candidate used for production, syntax or Git range checks.
const fs=require('node:fs'),{execFileSync}=require('node:child_process'),assert=require('node:assert/strict')
const {base,restore}=require('./casedesk-legacy.json')
const compat='/workspace/work/legacy'
assert.equal(process.cwd(),'/workspace/work/repo')
assert.equal(process.env.ARA_CI_FIXTURE,'isolated-container')
assert(!fs.existsSync(compat))
const git=(...args)=>execFileSync('git',args)
git('merge-base','--is-ancestor',base,'HEAD')
git('worktree','add','--detach',compat,'HEAD')
for(const name of restore){
 assert(/^(?:api\/|js\/|pa-|general-inquiry)/.test(name)&&!name.includes('..'))
 const path=compat+'/'+name
 assert(fs.lstatSync(path).isFile())
 fs.writeFileSync(path,git('show',base+':'+name))
}
fs.symlinkSync('/opt/ara-ci/node_modules',compat+'/node_modules')
fs.writeFileSync('/workspace/outputs/RETAINED_PA_FIXTURE.json',JSON.stringify({candidate:git('rev-parse','HEAD').toString().trim(),base,restore,scope:'historical PA compatibility only'},null,2))
console.log('Isolated retained PA fixture',base,restore.length)
