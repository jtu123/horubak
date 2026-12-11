import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { test } from 'node:test';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';
import { revision } from '../src/analysis.js';
import { mediaConfig } from '../src/media-render-contract.js';

test('information HTTP binds owner, persisted clip/source, stale responses and canonical render geometry',async()=>{
 const db=openDatabase(':memory:');let calls=0,release:(()=>void)|undefined,entered:(()=>void)|undefined,hold=false;let latest:Record<string,unknown>|undefined,rendered:Record<string,unknown>|undefined;
 let nativeCancelled=false,subjectCalls=0;
 let subjectEntered:(()=>void)|undefined,subjectRelease:(()=>void)|undefined;
 let privateRequest:Record<string,unknown>|undefined,cancelRequest:Record<string,unknown>|undefined,cancels=0;
 const provider=express();provider.use(express.json());
 provider.get('/api/media/config',(_q,s)=>s.json({...mediaConfig('cloud'),wordHighlightVersion:1,informationLayoutVersion:1}));
 provider.post('/api/information/analyze',async(q,s)=>{calls++;privateRequest=q.body;nativeCancelled=false;if(hold){entered?.();await new Promise<void>(resolve=>{release=resolve;});} const b=q.body;latest={version:1,id:b.analysisId,sourceUploadId:b.source.uploadId,sourceGeneration:b.source.generation,startSeconds:b.startSeconds,endSeconds:b.endSeconds,state:'completed',coverage:[{start:b.startSeconds,end:b.endSeconds}],regions:[{id:'slide-1',kind:'slide',start:b.startSeconds,end:b.endSeconds,box:{x:.1,y:.1,width:.6,height:.5},confidence:.9}],failedRanges:[]};if(nativeCancelled)latest={...latest,state:'partial',coverage:[{start:b.startSeconds,end:b.startSeconds+5}],regions:[],failedRanges:[{start:b.startSeconds+5,end:b.endSeconds,code:'CANCELLED'}]};s.json(latest);});
 provider.post('/api/full-tracking/jobs/window',async(_q,s)=>{subjectCalls++;if(subjectEntered){subjectEntered();await new Promise<void>(r=>{subjectRelease=r;});}s.json({result:null});});
 provider.post('/api/information/cancel',(q,s)=>{cancels++;nativeCancelled=true;cancelRequest=q.body;s.json({cancelled:true});});
 provider.post('/api/media/render',(q,s)=>{rendered=q.body;const bytes=Buffer.from('local-render-protocol-fixture');s.set({'Content-Type':'video/mp4','X-Horubak-Render-Protocol':'mp4-v1','X-Horubak-Render-Bytes':String(bytes.length)}).send(bytes);});
 const stub=provider.listen(0,'127.0.0.1');await new Promise<void>(r=>stub.once('listening',r));const a=stub.address();assert.ok(a&&typeof a!=='string');
 const origin='http://127.0.0.1:5173';const app=await createApp(db,{origin,secureCookies:false,rateLimit:1000,analysis:{baseUrl:'http://127.0.0.1:'+a.port,serviceToken:'local-only-synthetic-service-token-12345',fullTrackingEnabled:true}});
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));const address=server.address();assert.ok(address&&typeof address!=='string');const base='http://127.0.0.1:'+address.port;
 class Client{cookie='';csrf='';async send(path:string,method='GET',body?:unknown){const res=await fetch(base+path,{method,headers:{Cookie:this.cookie,Origin:origin,...(method==='GET'?{}:{'Content-Type':'application/json','X-CSRF-Token':this.csrf})},...(body===undefined?{}:{body:JSON.stringify(body)})});const c=res.headers.get('set-cookie');if(c)this.cookie=c.split(';')[0]!;const data=await res.json();if(data.csrfToken)this.csrf=data.csrfToken;return {status:res.status,data};}async signup(username:string){await this.send('/api/auth/csrf');return this.send('/api/auth/username/signup','POST',{username,password:'LocalCheck123',name:'자료 검증',email:username+'@example.invalid'});}}
 try{
 const owner=new Client(),other=new Client();const account=await owner.signup('infowner');assert.equal(account.status,201);assert.equal((await other.signup('infother')).status,201);const ownerId=account.data.user.id;
 const id=randomUUID(),uploadId=randomUUID(),stamp=new Date().toISOString();
 const edit={candidateId:'manual',start:10,end:40,subtitle:'',subtitleVisible:false,subtitleSize:26,subtitleColor:'#ffffff',subtitleBold:true,subtitlePosition:'bottom',subtitleHighlightKeywords:[],subtitleHighlightColor:'#ffe18b',cropX:50,cropY:50,scale:1,layout:'full',aspectRatio:'9:16'};
 const project={id,title:'자료',genre:'general',source:'file',sourceName:'local.mp4',fileSize:5000,duration:60,status:'ready',progress:100,favorite:false,createdAt:stamp,updatedAt:stamp,clips:[{id:'A',title:'장면',edit,createdAt:stamp,updatedAt:stamp}]};
 assert.equal((await owner.send('/api/workspace/projects','PUT',{ownerId,changes:[{project,revision:null}],deletes:[]})).status,200);
 const source={uploadId,filename:'local.mp4',size:5000,duration:60,width:1920,height:1080,objectKey:`originals/${ownerId}/${id}/${uploadId}`,generation:'1',checksum:'local-checksum'};
 db.prepare('INSERT INTO project_source_uploads VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(ownerId,id,uploadId,revision(project),source.filename,source.size,'video/mp4','{}',JSON.stringify(source),stamp,stamp);
 const path='/api/information/projects/'+id;
 assert.equal((await owner.send(path+'?clipId=A')).data.analysis,null);
 assert.equal((await other.send(path+'?clipId=A')).status,404);
 assert.equal((await owner.send(path+'/analyze','POST',{clipId:'missing'})).status,422);
 assert.equal((await owner.send(path+'/analyze','POST',{clipId:'A',source:{objectKey:'other'}})).status,422);assert.equal(calls,0);
 assert.equal((await owner.send(path+'/cancel','POST',{clipId:'A'})).status,409);assert.equal(cancels,0);
 const response=await owner.send(path+'/analyze','POST',{clipId:'A'});assert.equal(response.status,200);assert.equal(calls,1);const analysis=response.data.analysis;
 assert.deepEqual((await owner.send(path+'?clipId=A')).data.analysis,analysis);
 assert.equal((await owner.send(path+'/analyze','POST',{clipId:'A'})).data.analysis.id,analysis.id);assert.equal(calls,1);
 const changed={...project,clips:[{...project.clips[0]!,edit:{...edit,layout:'material',informationAnalysisId:analysis.id}}]};
 assert.equal((await owner.send('/api/workspace/projects','PUT',{ownerId,changes:[{project:changed,revision:0}],deletes:[]})).status,200);
 const render=await fetch(base+'/api/projects/'+id+'/render',{method:'POST',headers:{Cookie:owner.cookie,Origin:origin,'X-CSRF-Token':owner.csrf,'Content-Type':'application/json'},body:JSON.stringify({clipId:'A',sourceUploadId:uploadId,sourceGeneration:'1',workspaceVersion:2,transcript:null,edit:{...changed.clips[0]!.edit,informationAnalysis:{regions:'untrusted'}}})});
 assert.equal(render.status,200);await render.arrayBuffer();assert.ok(rendered);assert.equal(Object.hasOwn(rendered!,'informationAnalysis'),false);const payload=rendered!.edit as Record<string,unknown>;
 assert.deepEqual(payload.informationAnalysis,analysis);assert.equal(Object.hasOwn(payload,'informationAnalysisId'),false);
 const bad=await fetch(base+'/api/projects/'+id+'/render',{method:'POST',headers:{Cookie:owner.cookie,Origin:origin,'X-CSRF-Token':owner.csrf,'Content-Type':'application/json'},body:JSON.stringify({clipId:'A',sourceUploadId:uploadId,sourceGeneration:'1',workspaceVersion:2,transcript:null,edit:{...changed.clips[0]!.edit,informationAnalysisId:randomUUID()}})});assert.equal(bad.status,409);await bad.arrayBuffer();
 const replacement={...source,generation:'2'};db.prepare('UPDATE project_source_uploads SET source_json=? WHERE upload_id=?').run(JSON.stringify(replacement),uploadId);
 assert.equal((await owner.send(path+'?clipId=A')).data.analysis,null);
 hold=true;let reached!:()=>void;const ready=new Promise<void>(r=>{reached=r;});entered=reached;
 const pending=owner.send(path+'/analyze','POST',{clipId:'A'});await ready;
 assert.equal((await other.send(path+'/cancel','POST',{clipId:'A'})).status,404);
 assert.equal((await owner.send(path+'/cancel','POST',{clipId:'A',analysisId:randomUUID()})).status,422);
 const csrf=await fetch(base+path+'/cancel',{method:'POST',headers:{Cookie:owner.cookie,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({clipId:'A'})});assert.equal(csrf.status,403);await csrf.arrayBuffer();assert.equal(cancels,0);
 assert.deepEqual(await owner.send(path+'/cancel','POST',{clipId:'A'}),{status:200,data:{cancelled:true}});
 assert.match(String(privateRequest!.attemptId),/^[a-f0-9-]{36}$/);assert.notEqual(privateRequest!.attemptId,privateRequest!.analysisId);
 assert.equal(cancels,1);assert.deepEqual(cancelRequest,{ownerId,projectId:id,analysisId:privateRequest!.analysisId,attemptId:privateRequest!.attemptId});

 db.prepare('UPDATE project_source_uploads SET source_json=? WHERE upload_id=?').run(JSON.stringify({...source,generation:'3'}),uploadId);release?.();
 assert.equal((await pending).status,409);assert.equal((await owner.send(path+'?clipId=A')).data.analysis,null);
 hold=false;const jobId=randomUUID(),currentSource={...source,generation:'3'};
 db.prepare('INSERT INTO tracking_full_jobs VALUES(?,?,?,?,?,?,?,?,?,?)').run(jobId,ownerId,id,revision(project),uploadId,JSON.stringify(currentSource),JSON.stringify({sourceSha256:'a'.repeat(64),processedSeconds:60,state:'completed'}),1,stamp,stamp);
 db.prepare('INSERT INTO tracking_full_selections VALUES(?,?,?,?)').run(jobId,'scene','track',stamp);
 let reachedSubject!:()=>void;const subjectReady=new Promise<void>(r=>{reachedSubject=r;});subjectEntered=reachedSubject;
 const afterNative=owner.send(path+'/analyze','POST',{clipId:'A'});await subjectReady;
 assert.equal((await owner.send(path+'/cancel','POST',{clipId:'A'})).status,200);subjectRelease?.();
 const cancelled=await afterNative;assert.equal(cancelled.status,409);assert.equal(cancelled.data.code,'INFORMATION_CANCELLED');
 assert.equal((await owner.send(path+'?clipId=A')).data.analysis,null);
 const oldAttempt=privateRequest!.attemptId,stableId=privateRequest!.analysisId;subjectEntered=undefined;
 const retry=await owner.send(path+'/analyze','POST',{clipId:'A'});assert.equal(retry.status,200);assert.equal(retry.data.analysis.id,stableId);assert.notEqual(privateRequest!.attemptId,oldAttempt);
 const previousWindows=subjectCalls;
 db.prepare('UPDATE project_source_uploads SET source_json=? WHERE upload_id=?').run(JSON.stringify({...source,generation:'4'}),uploadId);
 const newer=await owner.send(path+'/analyze','POST',{clipId:'A'});assert.equal(newer.status,200);assert.equal(subjectCalls,previousWindows);assert.equal(newer.data.analysis.subjectRegions,undefined);
 db.prepare('UPDATE project_source_uploads SET source_json=? WHERE upload_id=?').run(JSON.stringify({...source,generation:'5'}),uploadId);hold=true;
 let partialEntered!:()=>void;const partialReady=new Promise<void>(r=>{partialEntered=r;});entered=partialEntered;
 const native=owner.send(path+'/analyze','POST',{clipId:'A'});await partialReady;
 assert.equal((await owner.send(path+'/cancel','POST',{clipId:'A'})).status,200);release?.();
 const partial=await native;assert.equal(partial.status,200);assert.equal(partial.data.analysis.state,'partial');assert.equal(partial.data.analysis.failedRanges[0].code,'CANCELLED');
 assert.deepEqual((await owner.send(path+'?clipId=A')).data.analysis,partial.data.analysis);
 const stoppedAttempt=privateRequest!.attemptId;hold=false;
 const resumed=await owner.send(path+'/analyze','POST',{clipId:'A'});assert.equal(resumed.status,200);assert.equal(resumed.data.analysis.state,'completed');assert.equal(resumed.data.analysis.id,partial.data.analysis.id);assert.notEqual(privateRequest!.attemptId,stoppedAttempt);


 }finally{release?.();subjectRelease?.();server.closeAllConnections();stub.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await new Promise<void>(r=>stub.close(()=>r()));db.close();}
});
