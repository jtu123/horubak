import { afterEach, describe, expect, it, vi } from 'vitest';
const hooks=vi.hoisted(()=>{
  let cursor=0;const slots:unknown[]=[];const cleanups:Array<(()=>void)|void>=[];const pending:Array<()=>void>=[];
  return {
    render<T>(callback:()=>T){cursor=0;const value=callback();pending.splice(0).forEach(run=>run());return value;},
    useRef<T>(value:T){const index=cursor++;if(!(index in slots))slots[index]={current:value};return slots[index] as {current:T};},
    useState<T>(value:T){const index=cursor++;if(!(index in slots))slots[index]=value;return [slots[index] as T,(next:T|((previous:T)=>T))=>{slots[index]=typeof next==='function'?(next as (previous:T)=>T)(slots[index] as T):next;}] as const;},
    useEffect(run:()=>(()=>void)|void,deps:unknown[]){const index=cursor++,old=slots[index] as unknown[]|undefined;if(!old||deps.some((value,i)=>!Object.is(value,old[i]))){slots[index]=deps;pending.push(()=>{cleanups[index]?.();cleanups[index]=run();});}},
    reset(){cleanups.splice(0).forEach(run=>run?.());slots.length=0;pending.length=0;cursor=0;},
  };
});
vi.mock('react',()=>({useEffect:hooks.useEffect,useRef:hooks.useRef,useState:hooks.useState}));
vi.mock('./information-jobs',async importOriginal=>({...await importOriginal<typeof import('./information-jobs')>(),informationJobsApi:{config:vi.fn(),latest:vi.fn(),create:vi.fn(),status:vi.fn(),cancel:vi.fn(),resume:vi.fn(),window:vi.fn()}}));
import { informationJobsApi } from './information-jobs';
import { useInformationJobs } from './useInformationJobs';
import { normalizeProject } from '../workspace-model';
import type { FullSource } from '../full-tracking-model';
const config={enabled:true,protocol:'information-full-v1',chunkSeconds:60,sampleFps:2,maxSourceSeconds:36000,maxSourceBytes:4294967296} as const;
const job={version:1,id:'job',sourceUploadId:'upload',sourceGeneration:'7',policyVersion:'information-cv-2',duration:125.5,chunkSeconds:60,sampleFps:2,totalChunks:3,completedChunks:0,processedSeconds:0,regionCount:0,state:'queued',error:null,createdAt:'2026-12-11T00:00:00Z',updatedAt:'2026-12-11T00:00:01Z'} as const;
const project=normalizeProject({id:'p',title:'자료',source:'file',sourceName:'source.mp4',duration:125.5})!;
const source={uploadId:'upload',generation:'7',duration:125.5} as FullSource;
const settle=async()=>{for(let i=0;i<16;i++)await Promise.resolve();};
const defer=<T,>()=>{let done!:(value:T)=>void;return {promise:new Promise<T>(resolve=>{done=resolve;}),done:(value:T)=>done(value)};};
afterEach(()=>{hooks.reset();vi.resetAllMocks();vi.useRealTimers();});
describe('source-bound full information job hook',()=>{
  it('loads configuration and a saved job without creating native work, including after remount',async()=>{
    vi.mocked(informationJobsApi.config).mockResolvedValue(config);vi.mocked(informationJobsApi.latest).mockResolvedValue(job);
    vi.mocked(informationJobsApi.window).mockResolvedValue({job,result:null,digest:null});
    const render=()=>hooks.render(()=>useInformationJobs(project,source,true,'owner'));
    render();await settle();render();await settle();expect(render().job).toEqual(job);
    expect(informationJobsApi.create).not.toHaveBeenCalled();expect(informationJobsApi.resume).not.toHaveBeenCalled();
    hooks.reset();render();await settle();expect(render().job).toEqual(job);expect(informationJobsApi.latest).toHaveBeenCalledTimes(2);
  });
  it('never restores a late previous-owner or previous-generation response',async()=>{
    const old=defer<ReturnType<typeof informationJobsApi.latest> extends Promise<infer T>?T:never>();
    vi.mocked(informationJobsApi.config).mockResolvedValue(config);vi.mocked(informationJobsApi.latest).mockReturnValueOnce(old.promise).mockResolvedValueOnce(null);
    let owner='first',current=source;
    const render=()=>hooks.render(()=>useInformationJobs(project,current,true,owner));
    render();await settle();owner='second';current={...source,generation:'8'};render();await settle();old.done(job);await settle();
    expect(render().job).toBeNull();expect(render().window).toBeNull();expect(informationJobsApi.create).not.toHaveBeenCalled();
  });
  it('fences an in-flight poll when cancellation starts, and does not call a request acknowledgement cancelled',async()=>{
    vi.useFakeTimers();const poll=defer<typeof job>();
    vi.mocked(informationJobsApi.config).mockResolvedValue(config);vi.mocked(informationJobsApi.latest).mockResolvedValue(job);
    vi.mocked(informationJobsApi.window).mockResolvedValue({job,result:null,digest:null});vi.mocked(informationJobsApi.status).mockReturnValue(poll.promise);
    vi.mocked(informationJobsApi.cancel).mockResolvedValue({...job,state:'cancelling'});
    const render=()=>hooks.render(()=>useInformationJobs(project,source,true,'owner'));
    render();await settle();render();await vi.advanceTimersByTimeAsync(1500);await settle();
    await render().cancel();render();poll.done(job);await settle();
    expect(render().job?.state).toBe('cancelling');expect(informationJobsApi.resume).not.toHaveBeenCalled();
  });
  it('hides an old window immediately while another source-time window loads',async()=>{
    const complete={...job,state:'completed' as const,completedChunks:3,processedSeconds:125.5};
    const tail={version:1 as const,id:'tail',sourceUploadId:'upload',sourceGeneration:'7',startSeconds:120,endSeconds:125.5,state:'completed' as const,coverage:[{start:120,end:125.5}],regions:[],failedRanges:[]};
    const late=defer<{job:typeof complete;result:typeof tail|null;digest:string|null}>();
    vi.mocked(informationJobsApi.config).mockResolvedValue(config);vi.mocked(informationJobsApi.latest).mockResolvedValue(complete);
    vi.mocked(informationJobsApi.window).mockResolvedValueOnce({job:complete,result:{...tail,startSeconds:0,endSeconds:60,coverage:[{start:0,end:60}]},digest:'a'.repeat(64)}).mockReturnValueOnce(late.promise);
    const render=()=>hooks.render(()=>useInformationJobs(project,source,true,'owner'));
    render();await settle();render();await settle();expect(render().window?.result?.startSeconds).toBe(0);
    render().selectWindow(120);expect(render().window).toBeNull();expect(render().windowLoading).toBe(true);
    late.done({job:complete,result:tail,digest:'b'.repeat(64)});await settle();expect(render().window?.result?.endSeconds).toBe(125.5);
  });
  it('reconciles a timed-out start as a saved job instead of inventing failure or cancellation',async()=>{
    vi.mocked(informationJobsApi.config).mockResolvedValue(config);vi.mocked(informationJobsApi.latest).mockResolvedValueOnce(null).mockResolvedValueOnce(job);
    vi.mocked(informationJobsApi.create).mockRejectedValue(new Error('요청 시간 초과'));vi.mocked(informationJobsApi.window).mockResolvedValue({job,result:null,digest:null});
    const render=()=>hooks.render(()=>useInformationJobs(project,source,true,'owner'));
    render();await settle();await render().start();await settle();
    expect(render().job?.state).toBe('queued');expect(render().error).toContain('요청 시간 초과');expect(informationJobsApi.cancel).not.toHaveBeenCalled();
  });
  it('reads and cancels an existing active job when new generation is disabled',async()=>{
    vi.mocked(informationJobsApi.config).mockResolvedValue({...config,enabled:false});vi.mocked(informationJobsApi.latest).mockResolvedValue(job);
    vi.mocked(informationJobsApi.window).mockResolvedValue({job,result:null,digest:null});vi.mocked(informationJobsApi.cancel).mockResolvedValue({...job,state:'cancelling'});
    const render=()=>hooks.render(()=>useInformationJobs(project,source,true,'owner'));
    render();await settle();expect(render().job).toEqual(job);await render().resume();expect(informationJobsApi.resume).not.toHaveBeenCalled();
    await render().cancel();expect(render().job?.state).toBe('cancelling');
  });
  it('does not hide a real latest-job 404 as a missing optional capability',async()=>{
    vi.mocked(informationJobsApi.config).mockResolvedValue(config);vi.mocked(informationJobsApi.latest).mockRejectedValue(Object.assign(new Error('프로젝트 없음'),{status:404}));
    const render=()=>hooks.render(()=>useInformationJobs(project,source,true,'owner'));
    render();await settle();expect(render().error).toBe('프로젝트 없음');expect(render().config).toBeNull();
  });
  it('reaches a positive sub-millisecond tail without clamping it to the previous window',async()=>{
    const tinySource={...source,duration:120.0001};const tinyJob={...job,duration:120.0001,completedChunks:2,processedSeconds:120};
    vi.mocked(informationJobsApi.config).mockResolvedValue(config);vi.mocked(informationJobsApi.latest).mockResolvedValue(tinyJob);
    vi.mocked(informationJobsApi.window).mockResolvedValue({job:tinyJob,result:null,digest:null});
    const render=()=>hooks.render(()=>useInformationJobs({...project,duration:120.0001},tinySource,true,'owner'));
    render();await settle();render();await settle();expect(render().selectWindow(120)).toBe(true);
    expect(render().windowStart).toBe(120);await settle();
    expect(informationJobsApi.window).toHaveBeenLastCalledWith('p','job',120,expect.any(AbortSignal));
    expect(render().selectWindow(120.0001)).toBe(false);
  });
  it('uses the last existing window when an initial cursor equals an exact source end',async()=>{
    const exactSource={...source,duration:120},exactJob={...job,duration:120,totalChunks:2,completedChunks:2,processedSeconds:120,state:'completed' as const};
    vi.mocked(informationJobsApi.config).mockResolvedValue(config);vi.mocked(informationJobsApi.latest).mockResolvedValue(exactJob);
    vi.mocked(informationJobsApi.window).mockResolvedValue({job:exactJob,result:null,digest:null});
    const render=()=>hooks.render(()=>useInformationJobs({...project,duration:120},exactSource,true,'owner',120));
    render();await settle();expect(render().windowStart).toBe(60);
  });
  it('treats a missing optional route as unavailable without starting background work',async()=>{
    vi.mocked(informationJobsApi.config).mockRejectedValue(Object.assign(new Error('missing'),{status:404}));
    const render=()=>hooks.render(()=>useInformationJobs(project,source,true,'owner'));
    render();await settle();expect(render().config?.enabled).toBe(false);await render().start();
    expect(informationJobsApi.latest).not.toHaveBeenCalled();expect(informationJobsApi.create).not.toHaveBeenCalled();
  });
});
