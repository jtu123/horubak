import { HttpError } from './security.js';
import { validSpan } from './media-render-contract.js';
import type { TrackingEngineResult, TrackingSelection } from './tracking-validation.js';

export interface CropFrame { x:number; y:number; width:number; height:number; mode:'crop'|'full'; reason?:'missing_subject'|'gap'|'unfittable' }
export interface CropPlan { version:1; sourceWidth:number; sourceHeight:number; startSeconds:number; endSeconds:number; fps:30; frames:CropFrame[] }
const invalid = () => new HttpError(502,'CROP_TRACKING_INVALID','자동 구도에 필요한 추적 좌표와 원본을 확인하지 못했습니다.');
const missing = () => new HttpError(409,'CROP_TRACKING_NOT_READY','자동 구도에 필요한 원본 구간의 피사체 분석을 먼저 완료해 주세요.');
const clamp = (n:number,a:number,b:number) => Math.max(a,Math.min(b,n));
const even = (n:number) => Math.floor(n/2)*2;

/** Count the JSON decimal endpoints without an inexact intermediate multiplication. */
function frameCount(start:number,end:number):number {
  const decimal=(value:number)=>{
    const [coefficient,exponent='0']=String(value).split(/e/i),[whole,fraction='']=coefficient!.split('.');
    return {units:BigInt(whole!+fraction),exponent:Number(exponent)-fraction.length};
  };
  const a=decimal(start),b=decimal(end),exponent=Math.min(a.exponent,b.exponent,0),unit=10n**BigInt(-exponent);
  const numerator=(b.units*10n**BigInt(b.exponent-exponent)-a.units*10n**BigInt(a.exponent-exponent))*30n;
  return Number((numerator+unit-1n)/unit);
}

/** A fixed 30fps plan in displayed-source coordinates. Consumers never interpolate it. */
export function buildCropPlan(windows:TrackingEngineResult[], selections:TrackingSelection[], start:number,end:number):CropPlan {
  if (!Number.isFinite(start)||!Number.isFinite(end)||start<0||!validSpan(start,end)||!windows.length||windows.length>3) throw invalid();
  const ordered=[...windows].sort((a,b)=>a.range.start-b.range.start), source=ordered[0]!.source;
  if (!Number.isInteger(source.width)||!Number.isInteger(source.height)||source.width<2||source.height<2||source.width>4096||source.height>4096||source.width*source.height>4096*2160||end>source.duration) throw invalid();
  const all=ordered.flatMap(w=>w.tracks.flatMap(t=>t.observations));
  if (all.length>4320||all.some(o=>!Number.isFinite(o.time)||o.bbox.length!==4||o.bbox.some(n=>!Number.isFinite(n))||o.bbox[0]<0||o.bbox[1]<0||o.bbox[2]<=0||o.bbox[3]<=0||o.bbox[0]+o.bbox[2]>1.000001||o.bbox[1]+o.bbox[3]>1.000001)) throw invalid();
  if (ordered.some(w=>w.sourceSha256!==ordered[0]!.sourceSha256||JSON.stringify(w.source)!==JSON.stringify(source)||w.range.sampleFps!==2)) throw invalid();
  let cursor=start;
  for(const w of ordered) {
    if(w.range.start>cursor+1e-6) break;
    if(w.range.end>cursor) cursor=w.range.end;
  }
  if(cursor<end-1e-6) throw missing();
  const pixelW=even(Math.min(source.width,source.height*9/16)), pixelH=even(Math.min(source.height,source.width*16/9));
  if(Math.min(pixelW,pixelH)<2) throw new HttpError(422,'UNSUPPORTED_RENDER_EDIT','이 원본은 자동 구도를 적용할 수 있는 최소 화면 크기보다 작습니다.');
  const cw=pixelW/source.width, ch=pixelH/source.height;
  const scenes=new Map<string,{start:number;end:number}>();
  const tracks=new Map<string,{time:number;bbox:number[];cx?:number;cy?:number}[]>();
  const chosen=new Map(selections.map(s=>[s.sceneId,s.trackId]));
  for(const w of ordered) {
    for(const s of w.scenes) {const old=scenes.get(s.id); scenes.set(s.id,{start:Math.min(old?.start??s.start,s.start),end:Math.max(old?.end??s.end,s.end)});}
    for(const t of w.tracks) {const key=t.sceneId+':'+t.id; tracks.set(key,[...(tracks.get(key)??[]),...t.observations.map(o=>({time:o.time,bbox:[...o.bbox]}))]);}
    for(const r of w.recommendations) if(!chosen.has(r.sceneId)) chosen.set(r.sceneId,r.trackId);
  }
  for(const [key,raw] of tracks) {
    const observations=raw.sort((a,b)=>a.time-b.time).filter((o,i,a)=>{
      if(i&&a[i-1]!.time===o.time){
        if(JSON.stringify(a[i-1]!.bbox)!==JSON.stringify(o.bbox)) throw invalid();
        return false;
      }
      return true;
    });
    let prev:typeof observations[number]|undefined;
    for(const o of observations) {
      const [x,y,w,h]=o.bbox as [number,number,number,number];
      if(w>cw||h>ch){prev=undefined;continue;}
      const prior=prev&&o.time-prev.time<=1?prev:undefined;
      // Keep an existing camera while the complete target fits with a small margin.
      const mx=Math.min(cw-w,.04*cw)/2, my=Math.min(ch-h,.04*ch)/2;
      o.cx=clamp(clamp(prior?.cx??x+w/2,x+w-cw/2+mx,x+cw/2-mx),cw/2,1-cw/2);
      o.cy=clamp(clamp(prior?.cy??y+h/2,y+h-ch/2+my,y+ch/2-my),ch/2,1-ch/2); prev=o;
    }
    tracks.set(key,observations);
  }
  const frames:CropFrame[]=[], sceneEntries=[...scenes];
  const full=(reason:CropFrame['reason']):CropFrame=>({x:0,y:0,width:1,height:1,mode:'full',reason});
  const count=frameCount(start,end);
  if(count>1800) throw invalid();
  for(let n=0;n<count;n++) {
    const time=start+n/30;
    const scene=sceneEntries.find(([,s])=>time>=s.start&&time<s.end);
    const obs=scene&&tracks.get(scene[0]+':'+chosen.get(scene[0]));
    if(!obs?.length){frames.push(full('missing_subject'));continue;}
    const nextIndex=obs.findIndex(o=>o.time>=time-1e-8), b=obs[nextIndex];
    const a=b&&Math.abs(b.time-time)<1e-8?b:obs[nextIndex-1];
    if(!a||!b||b.time-a.time>1+1e-8){frames.push(full('gap'));continue;}
    if(a.cx===undefined||b.cx===undefined||a.cy===undefined||b.cy===undefined){frames.push(full('unfittable'));continue;}
    const alpha=a===b?0:(time-a.time)/(b.time-a.time);
    const cx=a.cx+(b.cx-a.cx)*alpha, cy=a.cy+(b.cy-a.cy)*alpha;
    frames.push({x:even(clamp((cx-cw/2)*source.width,0,source.width-pixelW))/source.width,y:even(clamp((cy-ch/2)*source.height,0,source.height-pixelH))/source.height,width:cw,height:ch,mode:'crop'});
  }
  const plan:CropPlan={version:1,sourceWidth:source.width,sourceHeight:source.height,startSeconds:start,endSeconds:end,fps:30,frames};
  if(Buffer.byteLength(JSON.stringify(plan))>512*1024) throw invalid();
  return plan;
}
