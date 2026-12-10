import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCropPlan } from '../src/auto-crop-plan.js';
import type { TrackingEngineResult } from '../src/tracking-validation.js';

function window(start = 0, scene = 's1', track = 't1'): TrackingEngineResult {
  const observations = Array.from({length:120}, (_, i) => ({ time:start+i/2, bbox:[.1+i*.001,.25,.08,.5] as [number,number,number,number],confidence:.9 }));
  return {schemaVersion:1, sourceSha256:'a'.repeat(64),source:{width:1920,height:1080,duration:180},range:{start,end:start+60,sampleFps:2},model:{name:'fixture',version:'1',sha256:'b'.repeat(64)},scenes:[{id:scene,start,end:start+60}],tracks:[{id:track,sceneId:scene,classId:0,label:'person',start,end:start+59.5,meanConfidence:.9,observations,gaps:[]}],recommendations:[{sceneId:scene,trackId:track,reason:'stable'}],warnings:[]};
}
test('deterministic original-time crop, fractional start and frame bounds', () => {
  const windows=[window()]; const a=buildCropPlan(windows,[],.125,30.125);
  assert.deepEqual(a,buildCropPlan(windows,[],.125,30.125)); assert.equal(a.frames.length,900);
  assert.equal(a.startSeconds,.125); assert.ok(a.frames.every(f=>f.mode==='crop'&&f.x>=0&&f.x+f.width<=1&&f.y+f.height<=1));
});
test('60 second fetch boundary continues one scene/track; real cut changes immediately',()=>{
  const a=window(), b=window(60); b.tracks[0]!.observations.forEach(o=>o.bbox[0]=.219+(o.time-60)*.002);
  const p=buildCropPlan([a,b],[],59,89);
  for(const n of [27,30,33]) assert.equal(p.frames[n]!.mode,'crop');
  assert.ok(Math.abs(p.frames[29]!.x-p.frames[30]!.x)<.01);
  const cut=window(60,'s2','t2'); cut.tracks[0]!.observations.forEach(o=>o.bbox[0]=.8);
  const q=buildCropPlan([a,cut],[],59,89); assert.ok(q.frames[30]!.x-q.frames[29]!.x>.4);
});
test('explicit missing subject never changes to a recommended subject',()=>{
  const p=buildCropPlan([window()],[{sceneId:'s1',trackId:'absent'}],1,31);
  assert.ok(p.frames.every(f=>f.mode==='full'&&f.reason==='missing_subject'));
});
test('one missed 2fps sample interpolates; long gap and oversized subject show full source',()=>{
  const w=window(); w.tracks[0]!.observations=w.tracks[0]!.observations.filter(o=>o.time!==5&&!(o.time>10&&o.time<12));
  const p=buildCropPlan([w],[],1,31); assert.equal(p.frames[120]!.mode,'crop'); assert.equal(p.frames[300]!.mode,'full');
  const oversized=window(); oversized.tracks[0]!.observations.forEach(o=>o.bbox=[.1,.1,.8,.8]); assert.ok(buildCropPlan([oversized],[],1,31).frames.every(f=>f.mode==='full'&&f.reason==='unfittable'));
});
test('missing window, conflicting source, invalid boxes and over-limit spans fail closed',()=>{
  assert.throws(()=>buildCropPlan([window()],[],59,89));
  const other=window(60); other.sourceSha256='c'.repeat(64); assert.throws(()=>buildCropPlan([window(),other],[],59,89));
  const invalid=window(); invalid.tracks[0]!.observations[0]!.bbox=[NaN,0,.1,.1]; assert.throws(()=>buildCropPlan([invalid],[],0,30));
  assert.throws(()=>buildCropPlan([window()],[],0,60.001));
});


test('independent moving-target fixture preserves boxes and limits camera jitter',()=>{
  const w=window();
  // Ground truth is fixed before running the camera algorithm: small sinusoidal motion.
  for(const o of w.tracks[0]!.observations) o.bbox=[.4+.015*Math.sin(o.time/3),.25,.08,.5];
  const p=buildCropPlan([w],[],.125,30.125);
  let retained=0;const dx:number[]=[],dy:number[]=[];
  for(let n=0;n<p.frames.length;n++) {
    const f=p.frames[n]!, t=p.startSeconds+n/30;
    const x=.4+.015*Math.sin(t/3),y=.25,bw=.08,bh=.5;
    const area=Math.max(0,Math.min(f.x+f.width,x+bw)-Math.max(f.x,x))*Math.max(0,Math.min(f.y+f.height,y+bh)-Math.max(f.y,y));
    if(f.mode==='crop'&&area/(bw*bh)>=.9) retained++;
    if(n){dx.push(Math.abs(f.x-p.frames[n-1]!.x));dy.push(Math.abs(f.y-p.frames[n-1]!.y));}
  }
  assert.ok(retained/p.frames.length>=.95);
  dx.sort((a,b)=>a-b);dy.sort((a,b)=>a-b);assert.ok(dx[Math.floor(dx.length*.95)]!<=.01);assert.ok(dy[Math.floor(dy.length*.95)]!<=.01);
});

test('a source too small for an even 9:16 crop is rejected before publishing a plan',()=>{
  const w=window();w.source.width=2;w.source.height=2;w.tracks=[];w.recommendations=[];
  assert.throws(()=>buildCropPlan([w],[],0,30),{status:422,code:'UNSUPPORTED_RENDER_EDIT'});
});

test('frame count is exact decimal arithmetic, including a real sub-frame excess',()=>{
  for(const [start,end,count] of [[0,32.2,966],[0,32.7,981],[0,33.2,996],[0,33.7,1011],[0,32.20000000000001,967],[14.001,46.201,966]]) assert.equal(buildCropPlan([window()],[],start!,end!).frames.length,count);
});

test('camera follows a target that travels beyond one fixed crop without losing its box',()=>{
  const w=window();for(const o of w.tracks[0]!.observations)o.bbox=[.4+.25*Math.sin(o.time/3),.25,.08,.5];
  const p=buildCropPlan([w],[],.125,30.125);const positions=p.frames.map(f=>f.x);
  // 0.50 source-width travel minus the 0.236 crop slack requires at least 0.25 camera travel.
  assert.ok(Math.max(...positions)-Math.min(...positions)>.25);
  let success=0;
  for(let n=0;n<p.frames.length;n++){
    const f=p.frames[n]!,x=.4+.25*Math.sin((p.startSeconds+n/30)/3);
    const retained=Math.max(0,Math.min(f.x+f.width,x+.08)-Math.max(f.x,x))/.08;
    if(f.mode==='crop'&&retained>=.9)success++;
  }
  assert.ok(success/p.frames.length>=.95);
});
