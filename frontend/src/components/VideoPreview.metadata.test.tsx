import { describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
vi.mock('react',async importOriginal=>({...await importOriginal<typeof import('react')>(),useState:<T,>(initial:T)=>[initial,vi.fn()],useRef:<T,>(initial:T)=>({current:initial}),useEffect:()=>{},useLayoutEffect:()=>{}}));
vi.mock('../store',()=>({useWorkspace:()=>({videos:{source:'blob:readonly-source'}})}));
import { VideoPreview } from './VideoPreview';
import { manualEdit } from '../workspace-model';
import type { Project } from '../types';
const project={id:'source',source:'file',sourceName:'fixture.mp4',duration:125.5} as Project;
function nodes(node:ReactNode):ReactElement<Record<string,unknown>>[]{
  if(Array.isArray(node))return node.flatMap(nodes);
  if(!node||typeof node!=='object'||!('props'in node))return [];
  const element=node as ReactElement<Record<string,unknown>>;return [element,...nodes(element.props.children as ReactNode)];
}
function metadata(start:number,end:number,time:number,duration:number){
  const tree=VideoPreview({project:{...project,duration},edit:{...manualEdit(duration),start,end,layout:'full',subtitleVisible:false},time,playing:false,onTime:()=>{},onPlaying:()=>{}});
  const video=nodes(tree).find(node=>node.type==='video')!;
  const target={duration,currentTime:0};
  (video.props.onLoadedMetadata as (event:{currentTarget:typeof target})=>void)({currentTarget:target});
  return target.currentTime;
}
describe('source metadata playback boundary',()=>{
  it('starts a valid short tail within its readonly window rather than before it',()=>{
    expect(metadata(120,120.02,120,120.02)).toBe(120);
  });
  it('preserves the normal EOF safety cap while respecting the actual media duration',()=>{
    expect(metadata(30,60,45,120)).toBe(45);
    expect(metadata(30,60,200,120)).toBe(119.95);
    expect(metadata(120,121,120,119.99)).toBeLessThanOrEqual(119.99);
  });
});
