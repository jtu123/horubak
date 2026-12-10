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
vi.mock('./api',()=>({request:vi.fn()}));
import { request } from './api';
import { useInformationAnalysis } from './information';
import { addProjectClip, normalizeProject } from '../workspace-model';
import type { FullSource } from '../full-tracking-model';
const project=addProjectClip(normalizeProject({id:'project',title:'자료',source:'file',sourceName:'source.mp4',duration:60})!,'clip');
const clip=project.clips![0];
const source={uploadId:'source',generation:'1'} as FullSource;
const analysis={version:1,id:'analysis',sourceUploadId:'source',sourceGeneration:'1',startSeconds:clip.edit.start,endSeconds:clip.edit.end,state:'completed',coverage:[{start:clip.edit.start,end:clip.edit.end}],regions:[],failedRanges:[]};
const settle=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
afterEach(()=>{hooks.reset();vi.resetAllMocks();});
describe('canonical information invalidation',()=>{
  it('removes the previous subject plan immediately when saved tracking selection changes',async()=>{
    vi.mocked(request).mockResolvedValueOnce({analysis});
    const render=()=>hooks.render(()=>useInformationAnalysis(project,clip,source,true,'owner'));
    render();await settle();expect(render().analysis).toEqual(analysis);
    let finish!:(value:unknown)=>void;
    vi.mocked(request).mockImplementationOnce(()=>new Promise(done=>{finish=done;}));
    render().reload();
    expect(render().analysis).toBeNull();expect(render().loading).toBe(true);
    finish({analysis:null});await settle();expect(render()).toMatchObject({analysis:null,loading:false,error:''});
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('does not restore a late old-generation read after source replacement',async()=>{
    let finish!:(value:unknown)=>void;let current=source;
    vi.mocked(request).mockImplementationOnce(()=>new Promise(done=>{finish=done;})).mockResolvedValueOnce({analysis:null});
    const render=()=>hooks.render(()=>useInformationAnalysis(project,clip,current,true,'owner'));
    render();current={...source,generation:'2'};render();finish({analysis});await settle();
    expect(render().analysis).toBeNull();expect(request).toHaveBeenCalledTimes(2);
  });
});
