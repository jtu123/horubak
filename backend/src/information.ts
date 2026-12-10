import { fullInformationForClip } from './information-jobs.js';
import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import type { Express, Request } from 'express';
import { callService, ownedProject, revision, type AnalysisOptions } from './analysis.js';
import type { Database } from './database-contract.js';
import { sourceResult, type FullSource } from './full-tracking-contract.js';
import { fullTrackingConfigured } from './full-tracking.js';
import { createSecurity, HttpError } from './security.js';
import { validSpan } from './media-render-contract.js';
import { validateInformation, type InformationAnalysis } from './information-contract.js';
import { validateTrackingResult, MAX_TRACKING_BYTES } from './tracking-validation.js';
import { subjectCells, type SubjectTrack } from './information-subjects.js';

const INFORMATION_POLICY='information-cv-2-layout-1-subject-cells-1';
const changed=()=>new HttpError(409,'INFORMATION_INPUT_CHANGED','원본이나 클립 구간·추적 선택이 변경됐어요. 자료를 다시 분석해 주세요.');
const invalid=()=>new HttpError(422,'INFORMATION_INPUT_INVALID','저장한 30~60초 클립과 서버 원본을 확인해 주세요.');
function context(db:Database,ownerId:string,projectId:string,clipId:string) {
  const project=ownedProject(db,ownerId,projectId) as ReturnType<typeof ownedProject> & {clips?:Array<{id:string;edit:Record<string,unknown>}>};
  const clips=project.clips?.filter(c=>c.id===clipId)??[]; if(clips.length!==1||project.source!=='file')throw invalid();
  const edit=clips[0]!.edit,start=edit.start,end=edit.end;
  if(typeof start!=='number'||typeof end!=='number'||!Number.isFinite(start)||!Number.isFinite(end)||start<0||end>project.duration||!validSpan(start,end))throw invalid();
  const sourceRevision=revision(project);
  const row=db.prepare('SELECT source_json FROM tracking_source_uploads WHERE owner_id=? AND project_id=? AND source_revision=? AND source_json IS NOT NULL ORDER BY created_at DESC,rowid DESC LIMIT 1').get(ownerId,projectId,sourceRevision);
  if(!row)throw new HttpError(409,'SOURCE_UPLOAD_REQUIRED','서버 원본 보관을 완료해 주세요.');
  const source=sourceResult(JSON.parse(String(row.source_json)));
  if(source.objectKey!==`originals/${ownerId}/${projectId}/${source.uploadId}`||end>source.duration)throw changed();
  const trackingRow=db.prepare('SELECT * FROM tracking_full_jobs WHERE owner_id=? AND project_id=? AND source_revision=? AND upload_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(ownerId,projectId,sourceRevision,source.uploadId);
  const tracking=trackingRow&&JSON.stringify(sourceResult(JSON.parse(String(trackingRow.source_json))))===JSON.stringify(source)?trackingRow:undefined;
  const selections=tracking?db.prepare('SELECT scene_id,track_id FROM tracking_full_selections WHERE job_id=? ORDER BY scene_id').all(String(tracking.id)):[];
  const trackingIdentity=tracking?JSON.stringify([tracking.id,JSON.parse(String(tracking.job_json)).sourceSha256,JSON.parse(String(tracking.job_json)).processedSeconds,JSON.parse(String(tracking.job_json)).state,selections]):null;
  const fingerprint=createHash('sha256').update(JSON.stringify([INFORMATION_POLICY,ownerId,projectId,clipId,sourceRevision,source,start,end,trackingIdentity])).digest('hex');
  const id=fingerprint.slice(0,8)+'-'+fingerprint.slice(8,12)+'-5'+fingerprint.slice(13,16)+'-a'+fingerprint.slice(17,20)+'-'+fingerprint.slice(20,32);
  return {ownerId,projectId,clipId,sourceRevision,source,start,end,fingerprint,id,tracking,selections};
}
type Context=ReturnType<typeof context>;
function stored(db:Database,ctx:Context):InformationAnalysis|null {
  const row=db.prepare('SELECT result_json FROM information_analyses WHERE owner_id=? AND project_id=? AND clip_id=? AND fingerprint=?').get(ctx.ownerId,ctx.projectId,ctx.clipId,ctx.fingerprint);
  return row?validateInformation(JSON.parse(String(row.result_json)),{id:ctx.id,sourceUploadId:ctx.source.uploadId,sourceGeneration:ctx.source.generation,startSeconds:ctx.start,endSeconds:ctx.end},true):null;
}
export function resolveInformation(db:Database,ownerId:string,projectId:string,clipId:string,source:FullSource,start:number,end:number,id:unknown) {
  const ctx=context(db,ownerId,projectId,clipId), result=stored(db,ctx);
  if(!result||result.id!==id||ctx.source.uploadId!==source.uploadId||ctx.source.generation!==source.generation||ctx.start!==start||ctx.end!==end)throw changed();
  return result;
}
async function subjects(ctx:Context,analysis:AnalysisOptions|undefined,deadline:number,isCancelled:()=>boolean) {
  if(!ctx.tracking||!ctx.selections.length)return [];
  const job=JSON.parse(String(ctx.tracking.job_json));
  if(!job.sourceSha256||job.processedSeconds<ctx.end)return [];
  const tracks:SubjectTrack[]=[];
  for(let from=Math.floor(ctx.start/60)*60;from<ctx.end;from+=60){
    const remaining=Math.floor(deadline-performance.now());if(remaining<=0||isCancelled())return [];
    let payload:Record<string,unknown>;
    try{payload=await callService(analysis,'/api/full-tracking/jobs/window',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jobId:ctx.tracking.id,start:from})},Math.min(15_000,remaining),MAX_TRACKING_BYTES);}
    catch(error){if(error instanceof HttpError&&error.status===504)return [];throw error;}
    if(payload.result===null)continue;
    const window=validateTrackingResult(payload.result,ctx.source.duration,{start:from,end:Math.min(from+60,ctx.source.duration),sampleFps:2},true);
    if(window.sourceSha256!==job.sourceSha256||window.source.width!==ctx.source.width||window.source.height!==ctx.source.height)throw changed();
    for(const track of window.tracks){
      if(!ctx.selections.some(s=>s.scene_id===track.sceneId&&s.track_id===track.id))continue;
      const scene=window.scenes.find(s=>s.id===track.sceneId)!;
      tracks.push({sceneId:track.sceneId,trackId:track.id,start:Math.max(scene.start,track.start),end:Math.min(scene.end,track.end),gaps:track.gaps,
        observations:track.observations.map(o=>({time:o.time,box:{x:o.bbox[0],y:o.bbox[1],width:o.bbox[2],height:o.bbox[3]}}))});
    }
  }
  return subjectCells(ctx.start,ctx.end,tracks);
}
export function mountInformation(app:Express,db:Database,security:ReturnType<typeof createSecurity>,analysis?:AnalysisOptions) {
  const pending=new Map<string,{work:Promise<InformationAnalysis>;attemptId:string}>();
  const cancelled=new Set<string>();
  const owner=(req:Request)=>security.user(req).id;
  app.get('/api/information/projects/:id',(req,res)=>{
    const clipId=req.query.clipId;if(typeof clipId!=='string'||!clipId||clipId.length>100)throw invalid();
    res.json({analysis:stored(db,context(db,owner(req),String(req.params.id),clipId))});
  });
  app.post('/api/information/projects/:id/cancel',(req,_res,next)=>{owner(req);security.verifyMutation(req);next();},express.json({limit:'2kb'}),async(req,res)=>{
    const clipId=req.body?.clipId;
    if(!req.body||Object.keys(req.body).length!==1||typeof clipId!=='string'||!clipId||clipId.length>100)throw invalid();
    const ctx=context(db,owner(req),String(req.params.id),clipId);
    const active=pending.get(ctx.id);
    if(!active)throw new HttpError(409,'INFORMATION_NOT_RUNNING','진행 중인 자료 분석이 없어요.');
    security.rate(req,'information-cancel:'+ctx.ownerId);
    cancelled.add(ctx.id);
    const result=await callService(analysis,'/api/information/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ownerId:ctx.ownerId,projectId:ctx.projectId,analysisId:ctx.id,attemptId:active.attemptId})},30_000,1024);
    if(result.cancelled!==true)throw new HttpError(502,'INFORMATION_RESPONSE_INVALID','분석 취소 응답을 확인하지 못했습니다.');
    if(context(db,ctx.ownerId,ctx.projectId,ctx.clipId).fingerprint!==ctx.fingerprint)throw changed();
    res.json({cancelled:true});
  });
  app.post('/api/information/projects/:id/analyze',(req,_res,next)=>{owner(req);security.verifyMutation(req);next();},express.json({limit:'2kb'}),async(req,res)=>{
    const clipId=req.body?.clipId;
    if(!req.body||Object.keys(req.body).length!==1||typeof clipId!=='string'||!clipId||clipId.length>100)throw invalid();
    const ctx=context(db,owner(req),String(req.params.id),clipId);
    if(!fullTrackingConfigured(analysis))throw new HttpError(503,'INFORMATION_NOT_CONFIGURED','자료 분석 서버 연결을 확인해 주세요.');
    const existing=stored(db,ctx);if(existing?.state==='completed')return res.json({analysis:existing});
    let active=pending.get(ctx.id);
    if(!active){
      security.rate(req,'information:'+ctx.ownerId);
      const attemptId=randomUUID();
      const work=(async()=>{
        const deadline=performance.now()+125_000;
        const expected={id:ctx.id,sourceUploadId:ctx.source.uploadId,sourceGeneration:ctx.source.generation,startSeconds:ctx.start,endSeconds:ctx.end};
        const reused=await fullInformationForClip(db,analysis,ctx,expected);
        const value=reused?.result??await callService(analysis,'/api/information/analyze',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ownerId:ctx.ownerId,projectId:ctx.projectId,analysisId:ctx.id,attemptId,source:ctx.source,startSeconds:ctx.start,endSeconds:ctx.end})},Math.max(1,Math.min(100_000,Math.floor(deadline-performance.now()))),256*1024);
        const result=validateInformation(value,{id:ctx.id,sourceUploadId:ctx.source.uploadId,sourceGeneration:ctx.source.generation,startSeconds:ctx.start,endSeconds:ctx.end});
        const checkCancellation=()=>{if(cancelled.has(ctx.id)&&!(result.state==='partial'&&result.failedRanges.some(r=>r.code==='CANCELLED')))throw new HttpError(409,'INFORMATION_CANCELLED','자료 분석을 중단했습니다.');};
        checkCancellation();
        const subjectRegions=cancelled.has(ctx.id)?[]:await subjects(ctx,analysis,deadline,()=>cancelled.has(ctx.id));
        checkCancellation();
        if(context(db,ctx.ownerId,ctx.projectId,ctx.clipId).fingerprint!==ctx.fingerprint)throw changed();
        const full=validateInformation({...result,...(subjectRegions.length?{subjectRegions}:{})},{id:ctx.id,sourceUploadId:ctx.source.uploadId,sourceGeneration:ctx.source.generation,startSeconds:ctx.start,endSeconds:ctx.end},true);
        return db.transaction(()=>{
          if(context(db,ctx.ownerId,ctx.projectId,ctx.clipId).fingerprint!==ctx.fingerprint)throw changed();
          const complete=stored(db,ctx);if(complete?.state==='completed')return complete;
          db.prepare('INSERT INTO information_analyses(id,owner_id,project_id,clip_id,fingerprint,result_json,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET result_json=excluded.result_json').run(ctx.id,ctx.ownerId,ctx.projectId,ctx.clipId,ctx.fingerprint,JSON.stringify(full),new Date().toISOString());
          if(reused)db.prepare('INSERT INTO information_analysis_origins(analysis_id,job_id,windows_json) VALUES(?,?,?) ON CONFLICT(analysis_id) DO NOTHING').run(ctx.id,reused.origin.jobId,JSON.stringify(reused.origin.windows));
          return full;
        });
      })(); active={work,attemptId};pending.set(ctx.id,active);
      void work.finally(()=>{pending.delete(ctx.id);cancelled.delete(ctx.id);}).catch(()=>{});
    }
    const result=await active.work;
    if(owner(req)!==ctx.ownerId||context(db,ctx.ownerId,ctx.projectId,ctx.clipId).fingerprint!==ctx.fingerprint)throw changed();
    res.json({analysis:result});
  });
}
