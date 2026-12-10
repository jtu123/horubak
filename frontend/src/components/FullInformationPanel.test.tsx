import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('../services/useInformationJobs',()=>({useInformationJobs:vi.fn()}));
vi.mock('./VideoPreview',()=>({VideoPreview:({edit,sourceVersion}:{edit:{start:number;end:number;layout:string;subtitleVisible:boolean};sourceVersion?:string})=><div data-start={edit.start} data-end={edit.end} data-layout={edit.layout} data-subtitles={String(edit.subtitleVisible)} data-source={sourceVersion}/> }));
import { FullInformationControls, InformationWindowPreview } from './FullInformationPanel';
import type { useInformationJobs } from '../services/useInformationJobs';
import { normalizeProject } from '../workspace-model';
import type { FullSource } from '../full-tracking-model';
const source={uploadId:'upload',generation:'7',duration:125.5,width:640,height:360} as FullSource;
const project=normalizeProject({id:'p',title:'원본',source:'file',duration:125.5})!;
const config={enabled:true,protocol:'information-full-v1',chunkSeconds:60,sampleFps:2,maxSourceSeconds:36000,maxSourceBytes:4294967296} as const;
const job={version:1,id:'job',sourceUploadId:'upload',sourceGeneration:'7',policyVersion:'policy',duration:125.5,chunkSeconds:60,sampleFps:2,totalChunks:3,completedChunks:0,processedSeconds:0,regionCount:0,state:'queued',error:null,createdAt:'2026-12-11T00:00:00Z',updatedAt:'2026-12-11T00:00:01Z'} as const;
const base=()=>({config,job:null,loading:false,error:'',operation:null,windowStart:0,window:null,windowLoading:false,windowError:'',selectWindow:()=>true,start:async()=>{},cancel:async()=>{},resume:async()=>{},reload:()=>{}} satisfies ReturnType<typeof useInformationJobs>);
const render=(patch:Partial<ReturnType<typeof useInformationJobs>>={},enabled=true)=>renderToStaticMarkup(<FullInformationControls project={project} source={source} enabled={enabled} state={{...base(),...patch}} onPause={()=>{}}/>);
describe('whole-source information controls',()=>{
  it('gates new work when unavailable or logged out, without advertising an analysis success',()=>{
    const html=render({config:{...config,enabled:false}});
    expect(html).toMatch(/disabled=""[^>]*>전체 원본 분석 시작/);expect(html).toContain('전체 자료 분석의 새 작업');
    expect(html).not.toContain('원본 전체 분석 완료');expect(render({},false)).toMatch(/disabled=""[^>]*>전체 원본 분석 시작/);
  });
  it('shows exact committed progress and separates cancellation intent from cleanup completion',()=>{
    const html=render({job:{...job,state:'cancelling',completedChunks:2,processedSeconds:120}});
    expect(html).toContain('중단 요청 처리 중');expect(html).toContain('2:00 / 2:05');expect(html).toContain('2 / 3 구간');
    expect(html).toContain('aria-label="전체 자료 분석 진행률"');expect(html).not.toContain('전체 분석 재개');
    const resumed=render({job:{...job,state:'cancelled',completedChunks:2,processedSeconds:120}});
    expect(resumed).toContain('전체 분석 재개');expect(resumed).toContain('전체 자료 분석 중단됨');
  });
  it('keeps active cancellation available while new generation is disabled',()=>{
    const html=render({config:{...config,enabled:false},job});
    expect(html).toMatch(/<button type="button" class="btn secondary full">전체 분석 중단/);
  });
  it('describes an unpublished window as unprocessed, never as having no materials',()=>{
    const html=render({job,window:{job,result:null,digest:null},windowStart:120});
    expect(html).toContain('2:00–2:05');expect(html).toContain('아직 처리되지 않은 구간');expect(html).not.toContain('자료 영역을 찾지 못했습니다');
    expect(html).not.toContain('이 구간 원본 보기');
  });
  it('keeps read errors visible and does not replace them with an empty success',()=>{
    const html=render({job,error:'원본 변경',windowError:'창 조회 실패'});
    expect(html).toContain('role="alert"');expect(html).toContain('원본 변경');expect(html).toContain('창 조회 실패');
    expect(html).not.toContain('자료 영역을 찾지 못했습니다');
  });
  it('does not exclude a valid tiny-tail origin from the source-position input',()=>{
    const html=render({job:{...job,duration:120.0001}});
    expect(html).toContain('max="120.0001"');
    expect(html).not.toContain('max="119.9991"');
  });
  it('offers source-time evidence and a read-only original preview for a 5.5second tail',()=>{
    const complete={...job,state:'completed' as const,completedChunks:3,processedSeconds:125.5};
    const result={version:1 as const,id:'tail',sourceUploadId:'upload',sourceGeneration:'7',startSeconds:120,endSeconds:125.5,state:'completed' as const,coverage:[{start:120,end:125.5}],regions:[{id:'r',kind:'slide' as const,start:120,end:125.5,box:{x:0,y:0,width:.5,height:.8},confidence:.8}],failedRanges:[]};
    const html=render({job:complete,windowStart:120,window:{job:complete,result,digest:'a'.repeat(64)}});
    expect(html).toContain('이 구간 원본 보기');expect(html).toContain('2:00–2:05 · 슬라이드');
    const preview=renderToStaticMarkup(<InformationWindowPreview project={project} source={source} result={result} initialTime={123} onClose={()=>{}}/>);
    expect(preview).toContain('aria-label="자료 분석 구간 원본"');expect(preview).toContain('data-start="120"');expect(preview).toContain('data-end="125.5"');
    expect(preview).toContain('data-layout="full"');expect(preview).toContain('data-subtitles="false"');expect(preview).toContain('data-source="upload"');
  });
});
