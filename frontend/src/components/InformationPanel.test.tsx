import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { InformationPanel } from './InformationPanel';
import { manualEdit } from '../workspace-model';
import type { InformationAnalysis } from '../information-layout';
import type { useInformationAnalysis } from '../services/information';
import type { Clip } from '../types';

const clip: Clip={id:'clip',title:'클립',createdAt:'',updatedAt:'',edit:manualEdit(60)};
const base: InformationAnalysis={version:1,id:'id',sourceUploadId:'upload',sourceGeneration:'1',startSeconds:0,endSeconds:60,state:'completed',coverage:[{start:0,end:60}],regions:[],failedRanges:[]};
const state=(analysis:InformationAnalysis|null,patch:Partial<ReturnType<typeof useInformationAnalysis>>={})=>({analysis,loading:false,analyzing:false,error:'',analyze:async()=>{},cancel:async()=>{},reload:()=>{},...patch});
const render=(s:ReturnType<typeof useInformationAnalysis>,saved=true)=>renderToStaticMarkup(<InformationPanel clip={clip} state={s} enabled saved={saved} canRender onApply={()=>true} onTime={()=>{}}/>);
describe('information area controls',()=>{
  it('shows a valid empty result without fabricating regions and blocks applying it',()=>{
    const html=render(state(base));
    expect(html).toContain('현재 구간에서 자료 영역을 찾지 못했습니다.');
    expect(html).toMatch(/disabled=""[^>]*>자료 중심/);
    expect(html).toMatch(/disabled=""[^>]*>상하 분할/);
  });
  it('keeps partial coverage and analysis errors visible',()=>{
    const html=render(state({...base,state:'partial',failedRanges:[{start:5,end:10,code:'DECODE'}]},{error:'원본 변경'}));
    expect(html).toContain('일부 구간 미확인');expect(html).toContain('미확인 구간 1개');expect(html).toContain('role="alert"');
    expect(html).toContain('원본 변경');
  });
  it('requires saved edits before an analysis and offers a running cancel action',()=>{
    expect(render(state(null),false)).toMatch(/disabled=""[^>]*>자료 영역 분석/);
    const html=render(state(null,{loading:true,analyzing:true}));
    expect(html).toContain('자료 분석 중단');expect(html).toContain('aria-busy="true"');
  });
  it('offers source-time evidence and marks subject absence as material fallback',()=>{
    const html=render(state({...base,regions:[{id:'r',kind:'slide',start:10,end:20,box:{x:0,y:0,width:.6,height:.8},confidence:.8}]}));
    expect(html).toContain('0:10–0:20');expect(html).toContain('슬라이드');expect(html).toContain('피사체 추적이 없는 시각');
  });
});
