import { afterEach, describe, expect, it, vi } from 'vitest';
import { informationJobsApi, parseInformationFullConfig, parseInformationFullJob, parseInformationFullWindow } from './information-jobs';
import { request } from './api';
import { parseInformationAnalysis } from '../information-layout';
vi.mock('./api',()=>({request:vi.fn()}));
const job={version:1,id:'job',sourceUploadId:'upload',sourceGeneration:'7',policyVersion:'information-cv-2',duration:125.5,chunkSeconds:60,sampleFps:2,totalChunks:3,completedChunks:2,processedSeconds:120,regionCount:20,state:'running',error:null,createdAt:'2026-12-11T00:00:00Z',updatedAt:'2026-12-11T00:01:00Z'};
const result={version:1,id:'window',sourceUploadId:'upload',sourceGeneration:'7',startSeconds:120,endSeconds:125.5,state:'completed',coverage:[{start:120,end:125.5}],regions:[],failedRanges:[]};
const config={enabled:true,protocol:'information-full-v1',chunkSeconds:60,sampleFps:2,maxSourceSeconds:36000,maxSourceBytes:4294967296};
afterEach(()=>vi.resetAllMocks());
describe('whole-source information contract',()=>{
  it('requires the negotiated version and refuses unknown states or false completed progress',()=>{
    expect(parseInformationFullConfig(config)).toEqual(config);
    expect(()=>parseInformationFullConfig({...config,protocol:'future-v2'})).toThrow();
    expect(()=>parseInformationFullJob({...job,version:2})).toThrow();
    expect(()=>parseInformationFullJob({...job,state:'partial'})).toThrow();
    expect(()=>parseInformationFullJob({...job,state:'completed'})).toThrow();
    expect(()=>parseInformationFullJob({...job,processedSeconds:120.001})).toThrow();
    expect(()=>parseInformationFullJob({...job,totalChunks:600})).toThrow();
  });
  it('accepts the short final window with source timestamps and discards internal source data',()=>{
    expect(()=>parseInformationAnalysis(result)).toThrow();
    const complete={...job,state:'completed',completedChunks:3,processedSeconds:125.5};
    const value=parseInformationFullWindow({job:{...complete,source:{objectKey:'not-public'}},result,digest:'a'.repeat(64)},120);
    expect(value.result?.startSeconds).toBe(120);expect(value.result?.endSeconds).toBe(125.5);
    expect(value.job).not.toHaveProperty('source');
  });
  it('does not accept uncommitted, wrong source or wrong window results',()=>{
    expect(()=>parseInformationFullWindow({job,result,digest:'a'.repeat(64)},120)).toThrow();
    const complete={...job,state:'completed',completedChunks:3,processedSeconds:125.5};
    expect(()=>parseInformationFullWindow({job:complete,result:{...result,sourceGeneration:'old'},digest:'a'.repeat(64)},120)).toThrow();
    expect(()=>parseInformationFullWindow({job:complete,result,digest:'a'.repeat(64)},60)).toThrow();
    expect(()=>parseInformationFullWindow({job:complete,result,digest:'invalid'},120)).toThrow();
    expect(()=>parseInformationFullWindow({job:complete,result:null,digest:null},120)).toThrow();
    expect(parseInformationFullWindow({job,result:null,digest:null},120).result).toBeNull();
  });
  it('bounds the 10-hour summary without accepting an oversized source or region count',()=>{
    expect(parseInformationFullJob({...job,duration:36000,totalChunks:600,completedChunks:600,processedSeconds:36000,regionCount:72000,state:'completed'}).totalChunks).toBe(600);
    expect(()=>parseInformationFullJob({...job,duration:36000.1,totalChunks:601})).toThrow();
    expect(()=>parseInformationFullJob({...job,regionCount:72100})).toThrow();
  });
});
describe('whole-source information requests',()=>{
  it('starts and resumes only the authenticated project job, with no browser source or geometry',async()=>{
    vi.mocked(request).mockResolvedValue({job});
    await informationJobsApi.create('p /1');
    expect(request).toHaveBeenLastCalledWith('/api/information/projects/p%20%2F1/jobs',{method:'POST',body:'{}',signal:undefined},90000);
    await informationJobsApi.resume('p','job');
    expect(request).toHaveBeenLastCalledWith('/api/information/projects/p/jobs/job/resume',{method:'POST',body:'{}',signal:undefined},90000);
    await informationJobsApi.cancel('p','job');
    expect(request).toHaveBeenLastCalledWith('/api/information/projects/p/jobs/job/cancel',{method:'POST',body:'{}',signal:undefined},90000);
  });
  it('rejects a mismatched status job and keeps an absent latest result absent',async()=>{
    vi.mocked(request).mockResolvedValueOnce({job:{...job,id:'another'}}).mockResolvedValueOnce({job:null});
    await expect(informationJobsApi.status('p','job')).rejects.toThrow();
    expect(await informationJobsApi.latest('p')).toBeNull();
  });
  it('validates window identity and passes abort signals to bounded reads',async()=>{
    const abort=new AbortController();
    vi.mocked(request).mockResolvedValue({job,result:null,digest:null});
    expect((await informationJobsApi.window('p','job',120,abort.signal)).result).toBeNull();
    expect(request).toHaveBeenLastCalledWith('/api/information/projects/p/jobs/job/window?start=120',{signal:abort.signal});
    await expect(informationJobsApi.window('p','other',120)).rejects.toThrow();
  });
});
