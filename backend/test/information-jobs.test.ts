import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { informationConfig, informationJob, informationWindow, clipFromWindows, INFORMATION_FULL_POLICY } from '../src/information-jobs-contract.js';
const source={uploadId:'33333333-3333-4333-8333-333333333333',filename:'source.mp4',size:1000,duration:125,width:640,height:360,objectKey:'originals/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/33333333-3333-4333-8333-333333333333',generation:'1',checksum:'test'};
const id=randomUUID(),now=new Date().toISOString();
const job=(patch={})=>({version:1,id,source,sourceUploadId:source.uploadId,sourceGeneration:'1',policyVersion:INFORMATION_FULL_POLICY,duration:125,chunkSeconds:60,sampleFps:2,totalChunks:3,completedChunks:3,processedSeconds:125,regionCount:3,state:'completed',error:null,createdAt:now,updatedAt:now,...patch});
function window(start:number,end:number){return {version:1,id:randomUUID(),sourceUploadId:source.uploadId,sourceGeneration:'1',startSeconds:start,endSeconds:end,state:'completed',coverage:[{start,end}],regions:[{id:'region',kind:'slide',start,end,box:{x:.1,y:.1,width:.6,height:.5},confidence:.8}],failedRanges:[]};}
test('full information config preserves disabled capability and exact limits',()=>{
 const input={enabled:false,protocol:'information-full-v1',chunkSeconds:60,sampleFps:2,maxSourceSeconds:36000,maxSourceBytes:4294967296};
 assert.deepEqual(informationConfig(input),input);
 assert.throws(()=>informationConfig({...input,maxSourceSeconds:36001}));
});
test('full job strips private source and validates exact contiguous prefix counters',()=>{
 const value=informationJob(job(),id,source);assert.equal('source' in value,false);assert.equal(value.processedSeconds,125);
 for(const patch of [{processedSeconds:124},{completedChunks:2},{totalChunks:2},{sourceGeneration:'other'},{source:{...source,generation:'2'}},{policyVersion:'future'},{regionCount:361}])assert.throws(()=>informationJob(job(patch),id,source),JSON.stringify(patch));
 assert.equal(informationJob(job({state:'interrupted',completedChunks:1,processedSeconds:60,regionCount:0}),id,source).state,'interrupted');
});
test('committed window accepts short tail, but rejects uncommitted/partial/different source and missing digest',()=>{
 const input={job:job(),result:window(120,125),digest:'a'.repeat(64)};
 assert.equal(informationWindow(input,id,source,124).result!.endSeconds,125);
 for(const change of [{digest:null},{result:{...input.result,state:'partial'}},{job:job({state:'running',completedChunks:2,processedSeconds:120,regionCount:2})},{result:{...input.result,sourceGeneration:'other'}}])assert.throws(()=>informationWindow({...input,...change},id,source,124));
 assert.equal(informationWindow({job:job({state:'running',completedChunks:2,processedSeconds:120,regionCount:2}),result:null,digest:null},id,source,124).result,null);
});
test('aligned clips reuse only exact committed windows without bridging holes or changing canonical id',()=>{
 const first=informationWindow({job:job(),result:window(0,60),digest:'a'.repeat(64)},id,source,0);
 const second=informationWindow({job:job(),result:window(60,120),digest:'b'.repeat(64)},id,source,60);
 const expected={id:randomUUID(),sourceUploadId:source.uploadId,sourceGeneration:'1',startSeconds:45,endSeconds:90};
 const result=clipFromWindows([first,second],expected)!;assert.equal(result.id,expected.id);assert.deepEqual(result.coverage,[{start:45,end:90}]);assert.equal(result.regions.length,2);assert.equal(result.regions[0]!.end,60);assert.equal(result.regions[1]!.start,60);
 assert.equal(clipFromWindows([first],expected),null);
 assert.equal(clipFromWindows([first,second],{...expected,startSeconds:14.001,endSeconds:74.001}),null);
 const gap={...first,result:{...first.result!,regions:[]}};
 assert.equal(clipFromWindows([gap,second],expected)!.regions[0]!.start,60);
});
