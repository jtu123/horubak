import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import type { Express, Request } from 'express';
import { callService, ownedProject, revision, type AnalysisOptions } from './analysis.js';
import type { Database } from './database-contract.js';
import { sourceResult, type FullSource } from './full-tracking-contract.js';
import { fullTrackingConfigured } from './full-tracking.js';
import { createSecurity, HttpError } from './security.js';
import { activeInformationJob, clipFromWindows, INFORMATION_FULL_POLICY, informationConfig, informationJob, informationWindow, type InformationFullJob, type InformationWindow } from './information-jobs-contract.js';
import type { InformationExpectation } from './information-contract.js';

interface JobRow {id:string;owner_id:string;project_id:string;source_revision:string;source_json:string;job_json:string;provisioned:number}
interface Control {epoch?:number;operation?:string|null;since?:number;cancelRequested?:boolean;uncertain?:boolean}
const changed=()=>new HttpError(409,'INFORMATION_INPUT_CHANGED','원본이 변경됐어요. 현재 원본으로 전체 자료를 분석해 주세요.');
const busy=()=>new HttpError(409,'INFORMATION_IN_PROGRESS','전체 자료 분석을 중단하고 회수가 완료된 뒤 원본을 변경해 주세요.');
const missing=()=>new HttpError(404,'NOT_FOUND','프로젝트 또는 전체 자료 작업을 찾지 못했습니다.');
const invalid=()=>new HttpError(400,'INVALID_INPUT','저장한 원본으로 전체 자료 분석을 요청해 주세요.');
const responseInvalid=()=>new HttpError(502,'INFORMATION_JOB_RESPONSE_INVALID','확정된 자료 분석 구간이 변경됐습니다. 다시 확인해 주세요.');
const disabled=()=>new HttpError(503,'INFORMATION_FULL_NOT_CONFIGURED','전체 자료 분석 작업 서버가 아직 연결되지 않았어요.');
const configOff={enabled:false,protocol:'information-full-v1',chunkSeconds:60,sampleFps:2,maxSourceSeconds:36000,maxSourceBytes:4294967296};
function sourceContext(db:Database,ownerId:string,projectId:string){
 const project=ownedProject(db,ownerId,projectId),sourceRevision=revision(project);
 if(project.source!=='file'||project.duration>36000)throw new HttpError(422,'INFORMATION_SOURCE_INVALID','10시간 이하의 서버 보관 원본을 선택해 주세요.');
 const row=db.prepare('SELECT source_json FROM tracking_source_uploads WHERE owner_id=? AND project_id=? AND source_revision=? AND source_json IS NOT NULL ORDER BY created_at DESC,rowid DESC LIMIT 1').get(ownerId,projectId,sourceRevision);
 const source=row?sourceResult(JSON.parse(String(row.source_json))):null;
 if(source&&source.objectKey!==`originals/${ownerId}/${projectId}/${source.uploadId}`)throw changed();
 return {ownerId,projectId,sourceRevision,source};
}
type Context=ReturnType<typeof sourceContext>;
const control=(row:JobRow):Control=>JSON.parse(row.job_json)._control??{};
const pending=(row:JobRow)=>!!control(row).operation&&Date.now()-(control(row).since??0)<180_000;
function cached(row:JobRow){return informationJob(JSON.parse(row.job_json),row.id,JSON.parse(row.source_json),false);}
function rowFor(db:Database,ownerId:string,projectId:string,id:string){return db.prepare('SELECT * FROM information_full_jobs WHERE owner_id=? AND project_id=? AND id=?').get(ownerId,projectId,id) as unknown as JobRow|undefined;}
function latest(db:Database,ctx:Context){return db.prepare('SELECT * FROM information_full_jobs WHERE owner_id=? AND project_id=? AND source_revision=? AND source_json=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(ctx.ownerId,ctx.projectId,ctx.sourceRevision,JSON.stringify(ctx.source)) as unknown as JobRow|undefined;}
function recheck(db:Database,ctx:Context,row:JobRow){
 const now=sourceContext(db,ctx.ownerId,ctx.projectId),current=rowFor(db,ctx.ownerId,ctx.projectId,row.id);
 if(!current)throw missing();
 if(now.sourceRevision!==ctx.sourceRevision||JSON.stringify(now.source)!==row.source_json||current.source_revision!==ctx.sourceRevision||current.source_json!==row.source_json)throw changed();
 return current;
}
function cache(db:Database,row:JobRow,job:InformationFullJob,provisioned=row.provisioned,transform?:(c:Control)=>Control,expectedEpoch?:number){
 return db.transaction(()=>{
  const current=rowFor(db,row.owner_id,row.project_id,row.id);if(!current)throw missing();
  if(expectedEpoch!==undefined&&(control(current).epoch??0)!==expectedEpoch)return cached(current);
  const intent=transform?transform(control(current)):control(current),previous=cached(current);
  const incoming=previous.completedChunks>job.completedChunks||previous.state==='completed'?previous:job;
  const value=intent.cancelRequested&&previous.state==='cancelled'?previous:intent.cancelRequested&&!['completed','cancelled'].includes(incoming.state)?{...incoming,state:'cancelling' as const,error:null}:incoming;
  db.prepare('UPDATE information_full_jobs SET job_json=?,provisioned=?,updated_at=? WHERE id=? AND owner_id=? AND project_id=?').run(JSON.stringify({...value,_control:intent}),Math.max(current.provisioned,provisioned),new Date().toISOString(),row.id,row.owner_id,row.project_id);
  return value;
 });
}
async function provider(analysis:AnalysisOptions|undefined,action:string,input:unknown,timeout=60_000,maximum=256*1024){
 return callService(analysis,'/api/information/jobs/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)},timeout,maximum);
}
async function refresh(db:Database,analysis:AnalysisOptions|undefined,ctx:Context,row:JobRow,timeout=60_000){
 const current=recheck(db,ctx,row);
 if(!current.provisioned||pending(current))return cached(current);
 const epoch=control(current).epoch??0;
 try{
  const value=await provider(analysis,control(current).cancelRequested?'cancel':'status',{jobId:row.id},timeout);recheck(db,ctx,row);
  return cache(db,current,informationJob(value.job,row.id,JSON.parse(row.source_json)),1,c=>({...c,uncertain:false}),epoch);
 }catch(error){
  if((control(recheck(db,ctx,row)).epoch??0)!==epoch)return cached(recheck(db,ctx,row));
  if(error instanceof HttpError&&error.status===404&&control(current).uncertain){
   recheck(db,ctx,row);return cache(db,current,{...cached(current),state:'failed',error:{code:'DISPATCH_FAILED',message:'분석 작업을 시작하지 못했어요. 다시 시도해 주세요.'}},1,c=>({...c,uncertain:false,cancelRequested:false}),epoch);
  }
  throw error;
 }
}
function pinWindow(db:Database,row:JobRow,start:number,digest:string){
 db.transaction(()=>{const old=db.prepare('SELECT digest FROM information_window_digests WHERE job_id=? AND start_seconds=?').get(row.id,start);
  if(old&&old.digest!==digest)throw responseInvalid();
  if(!old)db.prepare('INSERT INTO information_window_digests(job_id,start_seconds,digest) VALUES(?,?,?)').run(row.id,start,digest);
 });
}
async function readWindow(db:Database,analysis:AnalysisOptions|undefined,ctx:Context,row:JobRow,start:number,timeout=60_000,retry=true):Promise<InformationWindow>{
 const epoch=control(recheck(db,ctx,row)).epoch??0;
 const value=await provider(analysis,'window',{jobId:row.id,start},timeout);recheck(db,ctx,row);
 const window=informationWindow(value,row.id,JSON.parse(row.source_json),start);
 cache(db,row,window.job,1,undefined,epoch);
 if(window.result&&window.digest)pinWindow(db,row,window.result.startSeconds,window.digest);
 const job=cached(recheck(db,ctx,row)),end=Math.min(Math.floor(start/60)*60+60,job.duration);
 if(!window.result&&end<=job.processedSeconds){if(retry)return readWindow(db,analysis,ctx,row,start,timeout,false);throw responseInvalid();}
 if(window.result&&window.result.endSeconds>job.processedSeconds)throw responseInvalid();
 return {...window,job};
}
export async function fullInformationForClip(db:Database,analysis:AnalysisOptions|undefined,ctx:{ownerId:string;projectId:string;sourceRevision:string;source:FullSource},expected:InformationExpectation){
 if(!Number.isInteger(expected.startSeconds*2))return null;
 const context={...ctx},row=latest(db,context);if(!row?.provisioned||pending(row))return null;
 let job=cached(row);
 if(job.policyVersion!==INFORMATION_FULL_POLICY)return null;
 if(job.processedSeconds<expected.endSeconds)job=await refresh(db,analysis,context,row,10_000);
 if(job.processedSeconds<expected.endSeconds)return null;
 const windows:InformationWindow[]=[];
 for(let start=Math.floor(expected.startSeconds/60)*60;start<expected.endSeconds;start+=60){
  const value=await readWindow(db,analysis,context,row,start,10_000);if(!value.result)return null;windows.push(value);
 }
 const result=clipFromWindows(windows,expected);if(!result)return null;
 return {result,origin:{jobId:row.id,windows:windows.map(v=>({start:v.result!.startSeconds,digest:v.digest!}))}};
}
export function mountInformationJobs(app:Express,db:Database,security:ReturnType<typeof createSecurity>,analysis?:AnalysisOptions){
 const router=express.Router({mergeParams:true});
 const context=(req:Request)=>sourceContext(db,security.user(req).id,String(req.params.id));
 const configured=()=>{if(!fullTrackingConfigured(analysis))throw disabled();};
 const jobRow=(ctx:Context,id:string)=>{const row=rowFor(db,ctx.ownerId,ctx.projectId,id);if(!row)throw missing();return recheck(db,ctx,row);};
 const configuration=async()=>fullTrackingConfigured(analysis)?informationConfig(await callService(analysis,'/api/information/jobs/config',{method:'GET'},15_000,4096)):informationConfig(configOff);
 const mutation=[(req:Request,_s:unknown,next:()=>void)=>{context(req);security.verifyMutation(req);configured();if(!req.is('application/json'))throw new HttpError(415,'JSON_REQUIRED','JSON 요청이 필요합니다.');next();},express.json({limit:'1kb'}),(req:Request,_s:unknown,next:()=>void)=>{if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)||Object.keys(req.body).length)throw invalid();next();}];
 const ensureEnabled=async(ctx:Context,row?:JobRow)=>{if(!(await configuration()).enabled)throw disabled();if(row)recheck(db,ctx,row);else{const now=sourceContext(db,ctx.ownerId,ctx.projectId);if(now.sourceRevision!==ctx.sourceRevision||JSON.stringify(now.source)!==JSON.stringify(ctx.source))throw changed();}};
 const run=async(req:Request,ctx:Context,row:JobRow,action:'create'|'resume')=>{
  const token=randomUUID();
  const current=recheck(db,ctx,row);if(pending(current))return cached(current);
  try{cache(db,current,{...cached(current),state:'queued',error:null},1,c=>{if(c.operation && Date.now()-(c.since??0)<180_000)throw new HttpError(409,'INFORMATION_OPERATION_PENDING','이 작업의 요청을 처리 중이에요.');return {epoch:(c.epoch??0)+1,operation:token,since:Date.now(),uncertain:true,cancelRequested:false};});}
  catch(error){if(error instanceof HttpError&&error.code==='INFORMATION_OPERATION_PENDING')return cached(recheck(db,ctx,row));throw error;}
  const epoch=control(recheck(db,ctx,row)).epoch??0;
  try{
   const source=JSON.parse(row.source_json);
   const value=await provider(analysis,action,action==='create'?{ownerId:ctx.ownerId,projectId:ctx.projectId,jobId:row.id,source}:{jobId:row.id});
   const current=recheck(db,ctx,row);
   if(control(current).operation!==token)return cached(current);
   const job=cache(db,current,informationJob(value.job,row.id,source),1,c=>({...c,uncertain:false}),epoch);
   if(control(recheck(db,ctx,row)).cancelRequested){const cancel=await provider(analysis,'cancel',{jobId:row.id});recheck(db,ctx,row);return cache(db,row,informationJob(cancel.job,row.id,source),1,undefined,epoch);}
   return job;
  }catch(error){
   const current=rowFor(db,row.owner_id,row.project_id,row.id);
   if(current&&control(current).operation===token)cache(db,current,{...cached(current),state:'interrupted',error:{code:'DISPATCH_UNCERTAIN',message:'작업 상태를 다시 확인해 주세요.'}},1);
   throw error;
  }finally{
   const current=rowFor(db,row.owner_id,row.project_id,row.id);
   if(current&&control(current).operation===token)cache(db,current,cached(current),current.provisioned,c=>({...c,operation:null}));
  }
 };
 router.get('/config',async(req,res)=>{const ctx=context(req),value=await configuration();const now=context(req);if(now.sourceRevision!==ctx.sourceRevision||JSON.stringify(now.source)!==JSON.stringify(ctx.source))throw changed();res.json(value);});
 router.get('/latest',async(req,res)=>{const ctx=context(req),row=ctx.source?latest(db,ctx):undefined;res.json({job:row?await refresh(db,analysis,ctx,row):null});});
 router.post('/',...mutation,async(req,res)=>{
  const ctx=context(req),source=ctx.source;if(!source)throw new HttpError(409,'SOURCE_UPLOAD_REQUIRED','서버 원본 보관을 완료해 주세요.');
  await ensureEnabled(ctx);
  const newest=db.prepare('SELECT upload_id,source_json,session_json FROM tracking_source_uploads WHERE owner_id=? AND project_id=? AND source_revision=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(ctx.ownerId,ctx.projectId,ctx.sourceRevision);
  if(newest&&newest.upload_id!==source.uploadId&&!newest.source_json&&Date.parse(JSON.parse(String(newest.session_json)).expiresAt)>Date.now())throw new HttpError(409,'SOURCE_UPLOAD_PENDING','새 원본 업로드를 완료한 뒤 분석해 주세요.');
  const fingerprint=createHash('sha256').update(JSON.stringify([INFORMATION_FULL_POLICY,ctx.ownerId,ctx.projectId,ctx.sourceRevision,source])).digest('hex');
  const id=fingerprint.slice(0,8)+'-'+fingerprint.slice(8,12)+'-5'+fingerprint.slice(13,16)+'-a'+fingerprint.slice(17,20)+'-'+fingerprint.slice(20,32);
  const existing=rowFor(db,ctx.ownerId,ctx.projectId,id);
  if(existing){const job=await refresh(db,analysis,ctx,existing);return res.status(202).json({job:!existing.provisioned&&!pending(existing)?await run(req,ctx,existing,'create'):job});}
  security.rate(req,'information-full:'+ctx.ownerId);
  const now=new Date().toISOString();
  const initial:InformationFullJob={version:1,id,sourceUploadId:source.uploadId,sourceGeneration:source.generation,policyVersion:INFORMATION_FULL_POLICY,duration:source.duration,chunkSeconds:60,sampleFps:2,totalChunks:Math.ceil(source.duration/60),completedChunks:0,processedSeconds:0,regionCount:0,state:'queued',error:null,createdAt:now,updatedAt:now};
  db.transaction(()=>{const current=sourceContext(db,ctx.ownerId,ctx.projectId);if(JSON.stringify(current.source)!==JSON.stringify(source)||current.sourceRevision!==ctx.sourceRevision)throw changed();db.prepare('INSERT OR IGNORE INTO information_full_jobs(id,owner_id,project_id,source_revision,source_json,job_json,provisioned,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id,ctx.ownerId,ctx.projectId,ctx.sourceRevision,JSON.stringify(source),JSON.stringify(initial),0,now,now);});
  const row=jobRow(ctx,id);res.status(202).json({job:await run(req,ctx,row,'create')});
 });
 router.get('/:jobId',async(req,res)=>{const ctx=context(req),row=jobRow(ctx,String(req.params.jobId));res.json({job:await refresh(db,analysis,ctx,row)});});
 router.get('/:jobId/window',async(req,res)=>{const ctx=context(req),row=jobRow(ctx,String(req.params.jobId));const start=typeof req.query.start==='string'&&req.query.start.trim()?Number(req.query.start):NaN;if(!ctx.source||!Number.isFinite(start)||start<0||start>=ctx.source.duration)throw new HttpError(422,'INFORMATION_RANGE_INVALID','원본 안의 자료 구간을 선택해 주세요.');res.json(await readWindow(db,analysis,ctx,row,start));});
 router.post('/:jobId/cancel',...mutation,async(req,res)=>{const ctx=context(req),row=jobRow(ctx,String(req.params.jobId));security.rate(req,'information-full-cancel:'+ctx.ownerId);const job=cached(row);if(!activeInformationJob(job)&&!control(row).uncertain)return res.json({job});cache(db,row,{...job,state:'cancelling'},row.provisioned,c=>({...c,cancelRequested:true}));if(pending(row))return res.json({job:cached(recheck(db,ctx,row))});if(!row.provisioned)return res.json({job:cache(db,row,{...job,state:'cancelled'},0,c=>({...c,uncertain:false}))});res.json({job:await refresh(db,analysis,ctx,row)});});
 router.post('/:jobId/resume',...mutation,async(req,res)=>{const ctx=context(req),row=jobRow(ctx,String(req.params.jobId));await ensureEnabled(ctx,row);if(pending(row))throw new HttpError(409,'INFORMATION_OPERATION_PENDING','이 작업의 요청을 처리 중이에요. 상태를 다시 확인해 주세요.');const job=await refresh(db,analysis,ctx,row);if(activeInformationJob(job)||job.state==='completed')return res.json({job});security.rate(req,'information-full-resume:'+ctx.ownerId);res.json({job:await run(req,ctx,row,job.error?.code==='DISPATCH_FAILED'||!row.provisioned?'create':'resume')});});
 app.use('/api/information/projects/:id/jobs',router);
 return {
  beforeSourceChange:async(req:Request)=>{const ctx=context(req);const rows=db.prepare('SELECT * FROM information_full_jobs WHERE owner_id=? AND project_id=? AND source_revision=?').all(ctx.ownerId,ctx.projectId,ctx.sourceRevision) as unknown as JobRow[];for(const row of rows){if(activeInformationJob(cached(row))||control(row).uncertain||pending(row)){const job=await refresh(db,analysis,ctx,row);const live=recheck(db,ctx,row);if(activeInformationJob(job)||control(live).uncertain||pending(live))throw busy();}}},
  assertNoReservedSourceChange:(ownerId:string,projectId:string,sourceRevision:string)=>{const rows=db.prepare('SELECT * FROM information_full_jobs WHERE owner_id=? AND project_id=? AND source_revision=?').all(ownerId,projectId,sourceRevision) as unknown as JobRow[];if(rows.some(row=>activeInformationJob(cached(row))||control(row).uncertain||pending(row)))throw busy();},
 };
}
