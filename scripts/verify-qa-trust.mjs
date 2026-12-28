// Pure policy and rollback fixtures. Never click a window, create a key or issue a grant.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { selection,transaction } from './qa-trust.mjs'
import { root } from './development-workspace.mjs'
import { reviewFailureMessage,reviewResponse } from '../tools/inkchapter-broker/review-result.mjs'

const rows=['codex','trae','dsh'].map((client,i)=>({client,fingerprint:'key'+i,review:{reviewId:'scope'+i}}))
const answer=rows.map(({fingerprint,review})=>({key:fingerprint,review:review.reviewId,install:false}))
for (let mask=1;mask<8;mask++) {
  const selected=answer.filter((_,i)=>mask&(1<<i))
  for (const install of [false,true]) {
    const result=selection(rows,selected.map(item=>({...item,install})))
    assert.deepEqual(result.map(x=>x.client),rows.filter((_,i)=>mask&(1<<i)).map(x=>x.client))
    assert.ok(result.every(item=>item.install===install))
  }
}
for (const invalid of [[],true,null,[null],[answer[0],answer[0]],answer.concat(answer[1]),
  [{...answer[0],key:'foreign'}],[{...answer[2],review:answer[1].review}],
  [{...answer[0],install:'yes'}],[{...answer[0],config:'other'}]]) assert.throws(()=>selection(rows,invalid))
const decode=output=>selection(rows,JSON.parse(output))
const processResult=(status,stdout='')=>({status,stdout,signal:null})
const expectFailure=(fn,code)=>assert.throws(fn,error=>reviewFailureMessage(error)===code && !error.cause)
assert.deepEqual(reviewResponse(processResult(0,JSON.stringify(answer)),decode).map(row=>row.client),rows.map(row=>row.client))
assert.equal(reviewResponse(processResult(0),output=>assert.equal(output,'')),undefined)
for (const [result,code] of [
  [processResult(20),'REVIEW_REJECTED'],
  [processResult(21),'REVIEW_CANCELLED'],
  [{error:{code:'ETIMEDOUT'},status:null},'REVIEW_TIMEOUT'],
  [{error:{code:'ENOENT',message:'synthetic private data'},status:null},'REVIEW_FAILED'],
  [{error:{code:'ENOBUFS'},status:0,stdout:JSON.stringify(answer)},'REVIEW_FAILED'],
  [{status:null,signal:'SIGTERM'},'REVIEW_FAILED'],
  [processResult(1),'REVIEW_FAILED'],
  [processResult(22),'REVIEW_FAILED'],
  [processResult(99),'REVIEW_FAILED'],
]) {
  let decoded=false
  expectFailure(()=>reviewResponse(result,()=>{decoded=true}),code)
  assert.equal(decoded,false)
}
for (const output of ['', 'synthetic private data', JSON.stringify([{...answer[0],review:'foreign'}])]) {
  expectFailure(()=>reviewResponse(processResult(0,output),decode),'REVIEW_FAILED')
}
assert.equal(reviewFailureMessage(Error('REVIEW_REJECTED')),undefined)
const undone=[]
await assert.rejects(transaction(async undo=>{
  undo.push(()=>undone.push('first'))
  undo.push(async()=>{undone.push('second');throw Error('REPLACED')})
  undo.push(()=>undone.push('third'))
  throw Error('STALE')
}),/RECOVERY_REQUIRED/)
assert.deepEqual(undone,['third','second','first'])
await assert.rejects(transaction(async undo=>{
  undo.push(()=>undone.push('last'));throw Error('STALE')
}),/STALE/)
assert.equal(undone.at(-1),'last')
assert.equal(await transaction(async undo=>{undo.push(()=>undone.push('unexpected'));return 42}),42)
assert.ok(!undone.includes('unexpected'))
const exe=path.join(root,'artifacts','agent-review','InkChapterReview.exe')
const migration=rows.map(({client},i)=>({Client:['Codex','TRAE','DSH'][i],Key:String(i).repeat(64),
  Review:String(i+4).repeat(64),Details:client,Deployment:'',Migration:true}))
for (const invalid of [migration.slice(0,2),migration.map((r,i)=>({...r,Migration:i!==0})),
  migration.map(r=>({...r,Increment:true})),migration.map(r=>({...r,Deployment:'unexpected'}))]) {
  const result=spawnSync(exe,[],{input:JSON.stringify(invalid),encoding:'utf8',windowsHide:true,timeout:5000})
  assert.equal(result.status,22)
  assert.equal(result.stdout,'')
  expectFailure(()=>reviewResponse(result,decode),'REVIEW_FAILED')
}
for (const [args,input] of [[['--yes'],'[]'],[[],'[]'],[[],'true'],[[],'[{"Client":"Codex","approved":true}]'],[[],'x'.repeat(65537)]]) {
  const result=spawnSync(exe,args,{input,encoding:'utf8',windowsHide:true,timeout:5000})
  assert.equal(result.status,22)
  assert.equal(result.stdout,'')
  expectFailure(()=>reviewResponse(result,decode),'REVIEW_FAILED')
}
const broker=path.join(root,'artifacts','agent','InkChapterBroker.exe')
for (const input of ['', 'x'.repeat(1801), 'synthetic\0input']) {
  const result=spawnSync(broker,['review-local-trust'],{input,encoding:'utf8',windowsHide:true,timeout:5000,stdio:['pipe','pipe','ignore']})
  assert.equal(result.status,22)
  assert.equal(result.stdout,'')
  expectFailure(()=>reviewResponse(result,decode),'REVIEW_FAILED')
}
console.log('14 client/installation subsets, 10 invalid selections, desktop outcome and rollback checks, and 12 native invalid requests passed')
