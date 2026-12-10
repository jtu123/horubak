import { afterEach, describe, expect, it, vi } from 'vitest';
import { informationApi } from './information';
import { request } from './api';
vi.mock('./api',()=>({request:vi.fn()}));
afterEach(()=>vi.clearAllMocks());
const result={version:1,id:'id',sourceUploadId:'upload',sourceGeneration:'7',startSeconds:0,endSeconds:30,state:'completed',coverage:[{start:0,end:30}],regions:[],failedRanges:[]};
describe('canonical information service',()=>{
  it('sends only the selected stored clip ID and a bounded timeout',async()=>{
    vi.mocked(request).mockResolvedValue({analysis:result});
    expect(await informationApi.analyze('project','clip')).toEqual(result);
    expect(request).toHaveBeenCalledWith('/api/information/projects/project/analyze',expect.objectContaining({method:'POST',body:'{"clipId":"clip"}'}),150000);
  });
  it('reads a stored response and preserves absence without a sample result',async()=>{
    vi.mocked(request).mockResolvedValue({analysis:null});
    expect(await informationApi.latest('project','clip')).toBeNull();
    vi.mocked(request).mockRejectedValue(new Error('source changed'));
    await expect(informationApi.latest('project','clip')).rejects.toThrow('source changed');
  });
  it('cancels through the owner-scoped clip API',async()=>{
    vi.mocked(request).mockResolvedValue({cancelled:true});await informationApi.cancel('project','clip');
    expect(request).toHaveBeenCalledWith('/api/information/projects/project/cancel',{method:'POST',body:'{"clipId":"clip"}'});
  });
});
