import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { validateInformation } from '../src/information-contract.js';
import { checkedMediaConfig, mediaConfig, renderEdit } from '../src/media-render-contract.js';
import { revision } from '../src/analysis.js';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';
const expected={id:'00000000-0000-4000-8000-000000000001',sourceUploadId:'upload',sourceGeneration:'1',startSeconds:10,endSeconds:40};
const value=()=>({...expected,version:1,state:'completed',coverage:[{start:10,end:40}],failedRanges:[],regions:[{id:'r1',kind:'slide',start:10,end:40,box:{x:.1,y:.1,width:.6,height:.5},confidence:.9}]});
test('information contract preserves bound source/time/geometry and strips no hidden fields',()=>{assert.deepEqual(validateInformation(value(),expected),value());});
test('information contract rejects changed source, range, raw diagnostics and malformed coordinates',()=>{
 for(const patch of [{sourceUploadId:'other'},{sourceGeneration:'2'},{startSeconds:9},{regions:[{...value().regions[0],box:{x:.9,y:0,width:.5,height:1}}]},{text:'raw OCR'},{state:'ready'}])assert.throws(()=>validateInformation({...value(),...patch},expected));
});
test('completed empty detection is valid but completed unprocessed coverage is not',()=>{
 assert.equal(validateInformation({...value(),regions:[]},expected).regions.length,0);
 assert.throws(()=>validateInformation({...value(),coverage:[]},expected));
 assert.throws(()=>validateInformation({...value(),coverage:[{start:10,end:24},{start:25,end:40}]},expected));
});
test('partial coverage cannot lend geometry to missing time',()=>{
 assert.throws(()=>validateInformation({...value(),state:'partial',coverage:[{start:10,end:20}],failedRanges:[{start:20,end:40,code:'DECODE_FAILED'}]},expected));
 assert.equal(validateInformation({...value(),state:'partial',coverage:[{start:10,end:20}],regions:[],failedRanges:[{start:20,end:40,code:'DECODE_FAILED'}]},expected).state,'partial');
});

test('one renderer can advertise independent auto-crop and information layout capabilities',()=>{
 const config={...mediaConfig('cloud'),autoCropVersion:1,informationLayoutVersion:1};
 assert.deepEqual(checkedMediaConfig(config),config);
 for(const key of ['autoCropVersion','informationLayoutVersion']){
  assert.throws(()=>checkedMediaConfig({...config,[key]:2}),{code:'MEDIA_CONFIG_INVALID'});
  assert.throws(()=>checkedMediaConfig({...config,[key]:null}),{code:'MEDIA_CONFIG_INVALID'});
 }
});

test('information layouts retain fixed geometry without restricting independent auto-crop plans',()=>{
 const edit={start:10,end:40,subtitleVisible:false,layout:'speaker',aspectRatio:'9:16',autoCrop:{version:1,jobId:randomUUID()},cropX:12,cropY:77,scale:2};
 assert.equal(renderEdit(edit,60,true).cropX,12);
 for(const layout of ['material','split']){
  const information={...edit,autoCrop:undefined,layout,informationAnalysisId:randomUUID(),cropX:50,cropY:50,scale:1};
  assert.equal(renderEdit(information,60,true).layout,layout);
  assert.throws(()=>renderEdit({...information,cropX:12},60,true),{code:'UNSUPPORTED_RENDER_EDIT'});
 }
});

test('saved auto-crop plus information layouts fail before any provider request',async t=>{
 const db=openDatabase(':memory:');let providerCalls=0;
 const provider=createServer((_req,res)=>{providerCalls++;res.writeHead(500).end();});provider.listen(0,'127.0.0.1');await once(provider,'listening');
 const privateAddress=provider.address();assert.ok(privateAddress&&typeof privateAddress!=='string');
 const origin='http://127.0.0.1:5173';
 const app=await createApp(db,{origin,secureCookies:false,rateLimit:100,analysis:{baseUrl:`http://127.0.0.1:${privateAddress.port}`,serviceToken:'q'.repeat(32),fullTrackingEnabled:true}});
 const server=createServer(app);server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{server.closeAllConnections();provider.closeAllConnections();await Promise.all([new Promise<void>(done=>server.close(()=>done())),new Promise<void>(done=>provider.close(()=>done()))]);db.close();});
 const address=server.address();assert.ok(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}`;
 const csrf=await fetch(base+'/api/auth/csrf');const csrfToken=(await csrf.json()).csrfToken;
 const signup=await fetch(base+'/api/auth/username/signup',{method:'POST',headers:{Origin:origin,Cookie:csrf.headers.getSetCookie()[0]!.split(';')[0]!, 'X-CSRF-Token':csrfToken,'Content-Type':'application/json'},body:JSON.stringify({username:'mixedcrop',email:'mixedcrop@example.invalid',name:'Local contract',password:'LocalCheck123'})});
 assert.equal(signup.status,201);const account=await signup.json();
 const headers={Origin:origin,Cookie:signup.headers.getSetCookie()[0]!.split(';')[0]!,'X-CSRF-Token':account.csrfToken,'Content-Type':'application/json'};
 const id=randomUUID(),uploadId=randomUUID(),clipId=randomUUID(),stamp=new Date().toISOString();
 const edit={start:10,end:40,subtitleVisible:false,layout:'material',aspectRatio:'9:16',informationAnalysisId:randomUUID(),autoCrop:{version:1,jobId:randomUUID()}};
 const project={id,source:'file',sourceName:'local.mp4',fileSize:1024,duration:60,clips:[{id:clipId,title:'Local',edit}]};
 const source={uploadId,filename:'local.mp4',size:1024,duration:60,width:1920,height:1080,objectKey:`originals/${account.user.id}/${id}/${uploadId}`,generation:'1',checksum:'local-checksum'};
 db.prepare('INSERT INTO projects(owner_id,id,document) VALUES(?,?,?)').run(account.user.id,id,JSON.stringify(project));
 db.prepare('INSERT INTO tracking_source_uploads VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(account.user.id,id,uploadId,revision(project),source.filename,source.size,'video/mp4','{}',JSON.stringify(source),stamp,stamp);
 for(const layout of ['material','split']){
  edit.layout=layout;db.prepare('UPDATE projects SET document=? WHERE owner_id=? AND id=?').run(JSON.stringify(project),account.user.id,id);
  const response=await fetch(base+'/api/projects/'+id+'/render',{method:'POST',headers,body:JSON.stringify({clipId,sourceUploadId:uploadId,sourceGeneration:'1',workspaceVersion:0,transcript:null,edit})});
  assert.equal(response.status,422);assert.equal((await response.json()).code,'UNSUPPORTED_RENDER_EDIT');assert.equal(providerCalls,0);
 }
});
