import { describe, expect, it } from 'vitest';
import { informationFrame, informationMatches, informationSlots, parseInformationAnalysis } from './information-layout';
import type { InformationAnalysis } from './information-layout';
import type { FullSource } from './full-tracking-model';

const analysis: InformationAnalysis = {version:1,id:'analysis',sourceUploadId:'upload',sourceGeneration:'7',startSeconds:10,endSeconds:40,state:'completed',
  coverage:[{start:10,end:25},{start:26,end:40}],failedRanges:[{start:20,end:21,code:'DECODE'}],
  regions:[{id:'a',kind:'slide',start:10,end:25,box:{x:0,y:0,width:.6,height:1},confidence:.8},
    {id:'b',kind:'board',start:26,end:40,box:{x:.5,y:0,width:.5,height:.8},confidence:.9}],
  subjectRegions:[{start:10,end:20,box:{x:.6,y:0,width:.4,height:1}}]};
describe('information layout source-time contract',()=>{
  it('selects half-open cut intervals and never fills coverage or failure gaps',()=>{
    expect(informationFrame(analysis,'split',19.999).mode).toBe('split');
    expect(informationFrame(analysis,'split',20).mode).toBe('full');
    expect(informationFrame(analysis,'split',21).mode).toBe('material');
    expect(informationFrame(analysis,'material',25).mode).toBe('full');
    expect(informationFrame(analysis,'material',26).material).toEqual(analysis.regions[1].box);
    expect(informationFrame(analysis,'material',40).mode).toBe('full');
  });
  it('requires the stored source generation and exact clip bounds',()=>{
    const source={uploadId:'upload',generation:'7'} as FullSource;
    expect(informationMatches(analysis,source,{start:10,end:40})).toBe(true);
    expect(informationMatches(analysis,{...source,generation:'8'},{start:10,end:40})).toBe(false);
    expect(informationMatches(analysis,source,{start:11,end:40})).toBe(false);
  });
  it('parses bounded coordinates and refuses a source-exceeding region',()=>{
    expect(parseInformationAnalysis(analysis)).toEqual(analysis);
    expect(()=>parseInformationAnalysis({...analysis,regions:[{...analysis.regions[0],box:{x:.5,y:0,width:.6,height:1}}]})).toThrow();
    expect(()=>parseInformationAnalysis({...analysis,coverage:[{start:9,end:40}]})).toThrow();
    expect(()=>parseInformationAnalysis({...analysis,regions:[{...analysis.regions[0],confidence:NaN}]})).toThrow();
  });
  it('accepts an exact decimal 60 second span but rejects a real excess',()=>{
    const shifted={...analysis,startSeconds:14.001,endSeconds:74.001,coverage:[{start:14.001,end:74.001}],regions:[],failedRanges:[],subjectRegions:[]};
    expect(parseInformationAnalysis(shifted).endSeconds).toBe(74.001);
    expect(()=>parseInformationAnalysis({...shifted,endSeconds:74.00100000000002})).toThrow();
    expect(()=>parseInformationAnalysis({...shifted,endSeconds:44.00099999999999,coverage:[]})).toThrow();
  });
  it('uses even output pixel geometry matching native FFmpeg slots',()=>{
    expect(informationSlots(true)).toEqual({width:1080,height:1920,available:1688,top:1152,bottom:536});
    expect(informationSlots(false).bottom).toBe(768);
  });
});
