import { HttpError } from './security.js';

export interface InformationBox { x: number; y: number; width: number; height: number }
export interface InformationRange { start: number; end: number }
export interface InformationAnalysis {
  version: 1; id: string; sourceUploadId: string; sourceGeneration: string;
  startSeconds: number; endSeconds: number; state: 'completed' | 'partial';
  coverage: InformationRange[];
  regions: Array<InformationRange & { id: string; kind: 'slide' | 'board' | 'screen'; box: InformationBox; confidence: number }>;
  failedRanges: Array<InformationRange & { code: string }>;
  subjectRegions?: Array<InformationRange & { box: InformationBox }>;
}
export type InformationExpectation = Pick<InformationAnalysis, 'id' | 'sourceUploadId' | 'sourceGeneration' | 'startSeconds' | 'endSeconds'>;
const invalid = (): never => { throw new HttpError(502, 'INFORMATION_RESPONSE_INVALID', '자료 영역의 원본·시간·위치를 확인하지 못했습니다.'); };
const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : invalid();
const numeric = (v: unknown, min: number, max: number): number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : invalid();
function exact(v: Record<string, unknown>, keys: string[]) { if (Object.keys(v).some(k => !keys.includes(k))) invalid(); }
export function informationBox(v: unknown): InformationBox {
  const r=object(v); exact(r,['x','y','width','height']);
  const x=numeric(r.x,0,1), y=numeric(r.y,0,1), width=numeric(r.width,Number.MIN_VALUE,1), height=numeric(r.height,Number.MIN_VALUE,1);
  if (x+width>1 || y+height>1) invalid();
  return {x,y,width,height};
}
export function validateInformation(value: unknown, expected: InformationExpectation, allowSubjects=false): InformationAnalysis {
  const r=object(value); exact(r,['version','id','sourceUploadId','sourceGeneration','startSeconds','endSeconds','state','coverage','regions','failedRanges',...(allowSubjects?['subjectRegions']:[])]);
  if (r.version!==1 || !['completed','partial'].includes(String(r.state)) || Object.entries(expected).some(([k,v])=>r[k]!==v)
    || Buffer.byteLength(JSON.stringify(r),'utf8')>256*1024) invalid();
  const range=(v: unknown):InformationRange=>{const a=object(v);const start=numeric(a.start,expected.startSeconds,expected.endSeconds),end=numeric(a.end,expected.startSeconds,expected.endSeconds);if(end<=start)invalid();return {start,end};};
  const list=(v:unknown)=>Array.isArray(v)&&v.length<=240?v:invalid();
  let previous=expected.startSeconds;
  const coverage=list(r.coverage).map(v=>{const a=object(v);exact(a,['start','end']);const t=range(a);if(t.start<previous)invalid();previous=t.end;return t;});
  const covered=(t:InformationRange)=>{let cursor=t.start;for(const c of coverage){if(c.end<=cursor)continue;if(c.start>cursor)break;cursor=Math.max(cursor,c.end);if(cursor>=t.end)return true;}return false;};
  const failedRanges=list(r.failedRanges).map(v=>{const a=object(v);exact(a,['start','end','code']);const t=range(a);if(typeof a.code!=='string'||!/^[A-Z0-9_]{1,64}$/.test(a.code)||coverage.some(c=>c.start<t.end&&c.end>t.start))invalid();return {...t,code:a.code as string};});
  if(r.state==='completed'&&(!covered({start:expected.startSeconds,end:expected.endSeconds})||failedRanges.length))invalid();
  const ids=new Set<string>();
  const regions=list(r.regions).map(v=>{const a=object(v);exact(a,['id','kind','start','end','box','confidence']);const t=range(a);
    if(typeof a.id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(a.id)||ids.has(a.id)||!['slide','board','screen'].includes(String(a.kind))||!covered(t))invalid();ids.add(a.id as string);
    return {...t,id:a.id as string,kind:a.kind as 'slide'|'board'|'screen',box:informationBox(a.box),confidence:numeric(a.confidence,0,1)};});
  const subjectRegions=r.subjectRegions===undefined?undefined:list(r.subjectRegions).map(v=>{const a=object(v);exact(a,['start','end','box']);return {...range(a),box:informationBox(a.box)};});
  return {...expected,version:1,state:r.state as 'completed'|'partial',coverage,regions,failedRanges,...(subjectRegions?{subjectRegions}:{})};
}
