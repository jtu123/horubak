import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
const hooks=vi.hoisted(()=>{
  let cursor=0;const slots:unknown[]=[];
  return {render<T>(callback:()=>T){cursor=0;return callback();},useState<T>(initial:T){const index=cursor++;if(!(index in slots))slots[index]=initial;return [slots[index] as T,(next:T)=>{slots[index]=next;}] as const;},reset(){cursor=0;slots.length=0;}};
});
vi.mock('react',async importOriginal=>({...await importOriginal<typeof import('react')>(),useState:hooks.useState}));
vi.mock('../services/useInformationJobs',()=>({useInformationJobs:vi.fn()}));
import { FullInformationControls, InformationWindowPreview } from './FullInformationPanel';
import type { useInformationJobs } from '../services/useInformationJobs';
import { normalizeProject } from '../workspace-model';
import type { FullSource } from '../full-tracking-model';
const project=normalizeProject({id:'p',title:'원본',source:'file',duration:125.5})!;
const source={uploadId:'upload',generation:'7',duration:125.5,width:640,height:360} as FullSource;
const job={version:1,id:'job',sourceUploadId:'upload',sourceGeneration:'7',policyVersion:'policy',duration:125.5,chunkSeconds:60,sampleFps:2,totalChunks:3,completedChunks:3,processedSeconds:125.5,regionCount:1,state:'completed',error:null,createdAt:'2026-12-11T00:00:00Z',updatedAt:'2026-12-11T00:00:01Z'} as const;
const result={version:1 as const,id:'tail',sourceUploadId:'upload',sourceGeneration:'7',startSeconds:120,endSeconds:125.5,state:'completed' as const,coverage:[{start:120,end:125.5}],regions:[{id:'r',kind:'slide' as const,start:123,end:125,box:{x:0,y:0,width:.5,height:.8},confidence:.8}],failedRanges:[]};
const state={config:{enabled:true,protocol:'information-full-v1',chunkSeconds:60,sampleFps:2,maxSourceSeconds:36000,maxSourceBytes:4294967296},job,loading:false,error:'',operation:null,windowStart:120,window:{job,result,digest:'a'.repeat(64)},windowLoading:false,windowError:'',selectWindow:()=>true,start:async()=>{},cancel:async()=>{},resume:async()=>{},reload:()=>{}} satisfies ReturnType<typeof useInformationJobs>;
function nodes(node:ReactNode):ReactElement<Record<string,unknown>>[]{
  if(Array.isArray(node))return node.flatMap(nodes);
  if(!node||typeof node!=='object'||!('props' in node))return [];
  const element=node as ReactElement<Record<string,unknown>>;
  return [element,...nodes(element.props.children as ReactNode)];
}
afterEach(()=>hooks.reset());
describe('whole information source preview interaction',()=>{
  it('opens a read-only short tail after pausing the editor, then closes it',()=>{
    const pause=vi.fn();const render=()=>hooks.render(()=>FullInformationControls({project,source,enabled:true,state,onPause:pause}));
    const button=nodes(render()).find(node=>node.type==='button'&&node.props.children==='이 구간 원본 보기')!;
    (button.props.onClick as ()=>void)();
    const modal=nodes(render()).find(node=>node.type===InformationWindowPreview)!;
    expect(pause).toHaveBeenCalledOnce();expect(modal.props.initialTime).toBe(120);expect(modal.props.result).toBe(result);
    (modal.props.onClose as ()=>void)();expect(nodes(render()).some(node=>node.type===InformationWindowPreview)).toBe(false);
  });
  it('opens evidence at its source time and immediately hides an old generation modal',()=>{
    const pause=vi.fn();let current=source;
    const render=()=>hooks.render(()=>FullInformationControls({project,source:current,enabled:true,state,onPause:pause}));
    const region=nodes(render()).find(node=>node.type==='button'&&Array.isArray(node.props.children)&&node.props.children.includes('슬라이드'))!;
    (region.props.onClick as ()=>void)();expect(nodes(render()).find(node=>node.type===InformationWindowPreview)!.props.initialTime).toBe(123);
    current={...source,generation:'8'};expect(nodes(render()).some(node=>node.type===InformationWindowPreview)).toBe(false);
  });
});
