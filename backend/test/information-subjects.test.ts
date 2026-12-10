import assert from 'node:assert/strict';
import { test } from 'node:test';
import { subjectCells, type SubjectTrack } from '../src/information-subjects.js';
const box=(x:number)=>({x,y:.1,width:.2,height:.7});
function track(start=14,end=75,sceneId='scene',trackId='person'):SubjectTrack{return {sceneId,trackId,start,end,gaps:[],observations:Array.from({length:Math.floor((end-start)*2)+1},(_,i)=>({time:start+i*.5,box:box(i%2?.6:.5)}))};}
test('60 second fractional clip uses at most120 clip-relative cells and encloses both adjacent observations',()=>{
 const rows=subjectCells(14.001,74.001,[track()]);assert.equal(rows.length,120);assert.equal(rows[0]!.start,14.001);assert.equal(rows.at(-1)!.end,74.001);
 assert.ok(rows.every((r,i)=>r.start===14.001+i*.5&&r.end===Math.min(74.001,14.001+(i+1)*.5)));assert.equal(rows[0]!.box.x,.5);assert.ok(rows[0]!.box.width>=.3-1e-15);
});
test('declared observation gaps cannot lend subject geometry to either touched cell',()=>{
 const t=track();t.gaps=[{start:19.9,end:20.1}];const rows=subjectCells(14.001,44.001,[t]);
 assert.ok(!rows.some(r=>r.start<20.1&&r.end>19.9));assert.ok(rows.some(r=>r.start===14.001+9*.5));
});
test('a cell straddling scene or selected identity change falls back to material',()=>{
 const rows=subjectCells(14.25,44.25,[track(14,20,'a','one'),track(20,45,'b','two')]);
 assert.ok(!rows.some(r=>r.start===19.75));assert.ok(rows.some(r=>r.start===20.25));
});
test('missing half-second observation is never bridged by a longer hold',()=>{
 const t=track();t.observations=t.observations.filter(o=>o.time!==20.5);const rows=subjectCells(14,44,[t]);
 assert.ok(!rows.some(r=>r.start===20||r.start===20.5));assert.ok(rows.some(r=>r.start===21));
});
test('same identity can be joined across adjacent tracking windows without joining distinct scenes',()=>{
 const first=track(14,60),second=track(60,75);const rows=subjectCells(14.001,74.001,[first,second]);
 assert.equal(rows.length,120);assert.ok(rows.some(r=>r.start===14.001+91*.5));
});

test('fractional cell endpoints use one origin clock without tiny unobserved holes',()=>{
 const rows=subjectCells(.001,60.001,[track(0,61)]);assert.equal(rows.length,120);
 for(let index=1;index<rows.length;index++)assert.equal(rows[index]!.start,rows[index-1]!.end);
 assert.equal(rows[8]!.start,4.001);assert.equal(rows.at(-1)!.end,60.001);
});
