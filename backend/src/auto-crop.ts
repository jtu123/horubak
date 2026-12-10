import type { AnalysisOptions } from './analysis.js';
import type { Database } from './database-contract.js';
import { jobResult, sameSource, sourceResult } from './full-tracking-contract.js';
import { renderChanged, semanticHash, type RenderSnapshot } from './render-snapshot.js';
import { renderProviderJson } from './render-transcript.js';
import { MAX_TRACKING_BYTES, validateTrackingResult, type TrackingEngineResult } from './tracking-validation.js';
import { buildCropPlan } from './auto-crop-plan.js';
import { HttpError } from './security.js';

/** Resolve only authenticated storage references. No browser coordinates enter this function. */
export async function loadCropPlan(db:Database,snapshot:RenderSnapshot,analysis:AnalysisOptions|undefined,signal:AbortSignal,recheck:()=>void) {
  const clip=snapshot.clips[0]!, auto=clip.edit.autoCrop;
  if(!auto||snapshot.clips.length!==1) throw new HttpError(422,'AUTO_CROP_REQUIRED','단일 세로 클립의 자동 구도를 선택해 주세요.');
  const readBinding=()=>{
    recheck();
    const row=db.prepare('SELECT source_revision,source_json,upload_id,provisioned FROM tracking_full_jobs WHERE id=? AND owner_id=? AND project_id=?').get(auto.jobId,snapshot.ownerId,snapshot.projectId);
    if(!row||row.source_revision!==snapshot.sourceRevision||row.upload_id!==snapshot.source.uploadId) throw renderChanged();
    const rawSource=JSON.parse(String(row.source_json));
    if(!sameSource(sourceResult(rawSource),snapshot.source)) throw renderChanged();
    if(!row.provisioned) throw new HttpError(409,'CROP_TRACKING_NOT_READY','피사체 분석이 준비된 뒤 자동 구도를 다시 불러와 주세요.');
    const selections=db.prepare('SELECT scene_id,track_id FROM tracking_full_selections WHERE job_id=? ORDER BY scene_id').all(auto.jobId).map(s=>({sceneId:String(s.scene_id),trackId:String(s.track_id)}));
    return {sourceRevision:row.source_revision,source:rawSource,selections};
  };
  const binding=readBinding(), bindingHash=semanticHash(binding);
  const check=()=>{
    if(semanticHash(readBinding())!==bindingHash) throw renderChanged();
    signal.throwIfAborted();
  };
  try {
    const status=await renderProviderJson(analysis,'/api/full-tracking/jobs/status',{jobId:auto.jobId},signal,check,32*1024);
    const job=jobResult(status,auto.jobId,snapshot.source);
    check();
    if(!job.sourceSha256) throw new HttpError(409,'CROP_TRACKING_NOT_READY','피사체 분석이 준비된 뒤 자동 구도를 다시 불러와 주세요.');
    const windows:TrackingEngineResult[]=[];
    // Include the neighbouring 2fps anchors; a 60-second clip touches at most three windows.
    const first=Math.floor(Math.max(0,clip.edit.startSeconds-.5)/60)*60;
    const last=Math.min(snapshot.source.duration,clip.edit.endSeconds+.5);
    for(let start=first;start<last;start+=60) {
      const end=Math.min(start+60,snapshot.source.duration);
      // An optional outer window cannot make already processed clip frames unavailable.
      if(start>=job.processedSeconds&&start>=clip.edit.endSeconds) break;
      const value=await renderProviderJson(analysis,'/api/full-tracking/jobs/window',{jobId:auto.jobId,start},signal,check,MAX_TRACKING_BYTES+32*1024);
      check();
      if(value.result===null||end>job.processedSeconds+1e-6) throw new HttpError(409,'CROP_TRACKING_NOT_READY','선택 구간의 피사체 분석을 먼저 완료해 주세요.');
      const window=validateTrackingResult(value.result,snapshot.source.duration,{start,end,sampleFps:2},true);
      if(window.sourceSha256!==job.sourceSha256||window.source.width!==snapshot.source.width||window.source.height!==snapshot.source.height) throw renderChanged();
      windows.push(window);
    }
    check();
    const plan=buildCropPlan(windows,binding.selections,clip.edit.startSeconds,clip.edit.endSeconds);
    const fingerprint=semanticHash({algorithm:1,snapshot:snapshot.fingerprint,jobId:auto.jobId,sourceSha256:job.sourceSha256,binding,windows:windows.map(semanticHash)});
    return {plan,fingerprint};
  } catch(error) {
    if(error instanceof HttpError) throw error;
    if(signal.aborted) throw new HttpError(504,'CROP_PLAN_TIMEOUT','자동 구도를 불러오는 시간이 초과됐습니다. 다시 시도해 주세요.');
    throw new HttpError(502,'CROP_TRACKING_UNREACHABLE','피사체 분석 결과를 불러오지 못했습니다. 다시 시도해 주세요.');
  }
}
