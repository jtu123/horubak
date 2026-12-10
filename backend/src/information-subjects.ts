import type { InformationBox, InformationRange } from './information-contract.js';

export interface SubjectTrack extends InformationRange {
 sceneId:string;trackId:string;gaps:InformationRange[];
 observations:Array<{time:number;box:InformationBox}>;
}
type SubjectCell=InformationRange & {box:InformationBox};
function enclosing(boxes:InformationBox[]):InformationBox {
 const x=Math.min(...boxes.map(b=>b.x)),y=Math.min(...boxes.map(b=>b.y));
 const right=Math.max(...boxes.map(b=>b.x+b.width)),bottom=Math.max(...boxes.map(b=>b.y+b.height));
 return {x,y,width:Math.min(1-x,right-x),height:Math.min(1-y,bottom-y)};
}
/** Cells share material's clip-relative2fps clock; missing support means no subject crop. */
export function subjectCells(start:number,end:number,tracks:SubjectTrack[]):SubjectCell[] {
 const groups=new Map<string,SubjectTrack>();
 for(const track of tracks){
  const key=JSON.stringify([track.sceneId,track.trackId]),old=groups.get(key);
  groups.set(key,old?{...old,start:Math.min(old.start,track.start),end:Math.max(old.end,track.end),gaps:[...old.gaps,...track.gaps],observations:[...old.observations,...track.observations]}:{...track,observations:[...track.observations]});
 }
 const supports=[...groups.values()].map(track=>{
  const observations=[...new Map(track.observations.map(o=>[o.time,o])).values()].sort((a,b)=>a.time-b.time);
  const intervals:SubjectCell[]=[];
  for(let index=1;index<observations.length;index++){
   const a=observations[index-1]!,b=observations[index]!;
   if(b.time-a.time>.5||a.time<track.start||b.time>track.end||track.gaps.some(g=>g.start<b.time&&g.end>a.time))continue;
   intervals.push({start:a.time,end:b.time,box:enclosing([a.box,b.box])});
  }
  return intervals;
 });
 const cells:SubjectCell[]=[];
 for(let index=0;index<120;index++){
  const from=start+index*.5,to=Math.min(end,start+(index+1)*.5);
  if(from>=end)break;
  for(const intervals of supports){
   let cursor=from;const boxes:InformationBox[]=[];
   for(const interval of intervals){
    if(interval.end<=cursor)continue;
    if(interval.start>cursor)break;
    boxes.push(interval.box);cursor=Math.min(to,interval.end);
    if(cursor===to)break;
   }
   if(cursor===to){cells.push({start:from,end:to,box:enclosing(boxes)});break;}
  }
 }
 return cells;
}
