import { HttpError } from './security.js';
import { sourceResult, type FullSource } from './full-tracking-contract.js';
import { validateInformation, type InformationAnalysis, type InformationExpectation } from './information-contract.js';

export const INFORMATION_FULL_POLICY = 'information-full-1:information-cv-2';
export interface InformationFullConfig { enabled: boolean; protocol: 'information-full-v1'; chunkSeconds: 60; sampleFps: 2; maxSourceSeconds: 36000; maxSourceBytes: 4294967296 }
export interface InformationFullJob {
 version: 1; id: string; sourceUploadId: string; sourceGeneration: string; policyVersion: string;
 duration: number; chunkSeconds: 60; sampleFps: 2; totalChunks: number; completedChunks: number;
 processedSeconds: number; regionCount: number;
 state: 'queued'|'running'|'cancelling'|'cancelled'|'interrupted'|'failed'|'completed';
 error: {code: string;message: string}|null; createdAt: string; updatedAt: string;
}
export interface InformationWindow { job: InformationFullJob; result: InformationAnalysis|null; digest: string|null }
const states = ['queued','running','cancelling','cancelled','interrupted','failed','completed'];
const invalid = (): never => {throw new HttpError(502,'INFORMATION_JOB_RESPONSE_INVALID','원본 자료 분석 작업과 완료 구간을 확인하지 못했습니다.');};
const object = (v: unknown): Record<string,unknown> => v && typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:invalid();
const integer = (v: unknown,min: number,max: number): number => typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max?v:invalid();
const uuid = (v: unknown): string => typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v)?v:invalid();
const stamp = (v: unknown): string => typeof v==='string'&&v.length<=40&&Number.isFinite(Date.parse(v))?v:invalid();
export const activeInformationJob = (job: InformationFullJob) => ['queued','running','cancelling'].includes(job.state);
export function informationConfig(value: unknown): InformationFullConfig {
 const v=object(value);
 if(typeof v.enabled!=='boolean'||v.protocol!=='information-full-v1'||v.chunkSeconds!==60||v.sampleFps!==2||v.maxSourceSeconds!==36000||v.maxSourceBytes!==4294967296)invalid();
 return {enabled:v.enabled as boolean,protocol:'information-full-v1',chunkSeconds:60,sampleFps:2,maxSourceSeconds:36000,maxSourceBytes:4294967296};
}
export function informationJob(value: unknown,id: string,source: FullSource,privateSource=true): InformationFullJob {
 const v=object(value);
 if(uuid(v.id)!==id||v.version!==1||v.sourceUploadId!==source.uploadId||v.sourceGeneration!==source.generation||v.policyVersion!==INFORMATION_FULL_POLICY||v.duration!==source.duration||v.chunkSeconds!==60||v.sampleFps!==2||!states.includes(String(v.state)))invalid();
 if(privateSource&&JSON.stringify(sourceResult(v.source))!==JSON.stringify(source))invalid();
 const totalChunks=integer(v.totalChunks,1,600),completedChunks=integer(v.completedChunks,0,totalChunks);
 if(totalChunks!==Math.ceil(source.duration/60)||v.processedSeconds!==Math.min(completedChunks*60,source.duration)||v.state==='completed'&&completedChunks!==totalChunks)invalid();
 const regionCount=integer(v.regionCount,0,completedChunks*120);
 let error: InformationFullJob['error']=null;
 if(v.error!==null){const e=object(v.error);if(typeof e.code!=='string'||!/^[A-Z0-9_]{1,64}$/.test(e.code))invalid();error={code:e.code as string,message:'전체 자료 분석을 완료하지 못했어요. 저장된 지점부터 다시 시작해 주세요.'};}
 return {version:1,id,sourceUploadId:source.uploadId,sourceGeneration:source.generation,policyVersion:INFORMATION_FULL_POLICY,duration:source.duration,chunkSeconds:60,sampleFps:2,totalChunks,completedChunks,processedSeconds:v.processedSeconds as number,regionCount,state:v.state as InformationFullJob['state'],error,createdAt:stamp(v.createdAt),updatedAt:stamp(v.updatedAt)};
}
export function informationWindow(value: unknown,id: string,source: FullSource,start: number): InformationWindow {
 const v=object(value),job=informationJob(v.job,id,source);
 if(!Number.isFinite(start)||start<0||start>=source.duration)invalid();
 const from=Math.floor(start/60)*60,end=Math.min(from+60,source.duration);
 if(v.result===null){if(v.digest!==null||end<=job.processedSeconds)invalid();return {job,result:null,digest:null};}
 const r=object(v.result),digest=typeof v.digest==='string'&&/^[a-f0-9]{64}$/.test(v.digest)?v.digest:invalid();
 const result=validateInformation(r,{id:uuid(r.id),sourceUploadId:source.uploadId,sourceGeneration:source.generation,startSeconds:from,endSeconds:end});
 if(result.state!=='completed'||result.regions.length>120||result.coverage.length>120||result.failedRanges.length||end>job.processedSeconds)invalid();
 return {job,result,digest};
}
/** Retain the clip clock: only global-grid starts can reuse immutable source cells. */
export function clipFromWindows(windows: InformationWindow[],expected: InformationExpectation): InformationAnalysis|null {
 if(!Number.isInteger(expected.startSeconds*2)||windows.length<1||windows.length>2)return null;
 const ordered=[...windows].sort((a,b)=>(a.result?.startSeconds??Infinity)-(b.result?.startSeconds??Infinity));
 let cursor=expected.startSeconds;
 const regions: InformationAnalysis['regions']=[];
 for(const window of ordered){
  const result=window.result;
  if(!result||result.sourceUploadId!==expected.sourceUploadId||result.sourceGeneration!==expected.sourceGeneration||result.startSeconds>cursor||result.endSeconds<=cursor)return null;
  const end=Math.min(result.endSeconds,expected.endSeconds);
  for(const [index,region] of result.regions.entries()){
   const start=Math.max(region.start,expected.startSeconds),finish=Math.min(region.end,expected.endSeconds);
   if(start<finish)regions.push({...region,id:'window-'+Math.floor(result.startSeconds/60)+'-region-'+index,start,end:finish});
  }
  cursor=end;
 }
 if(cursor!==expected.endSeconds||regions.length>120)return null;
 return validateInformation({...expected,version:1,state:'completed',coverage:[{start:expected.startSeconds,end:expected.endSeconds}],regions,failedRanges:[]},expected);
}
