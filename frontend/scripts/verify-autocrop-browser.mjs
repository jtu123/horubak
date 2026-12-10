/** Local native Chromium proof for the production geometry and presented-frame observer. */
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');
const dependencies = process.env.CODEX_NODE_MODULES;
const { chromium } = await import(dependencies ? pathToFileURL(resolve(dependencies, 'playwright-core/index.mjs')).href : 'playwright-core');
const { PNG } = await import(dependencies ? pathToFileURL(resolve(dependencies, 'pngjs/lib/png.js')).href : 'pngjs');
const fixture = resolve(process.argv[2]);
const output = resolve(process.argv[3] || fixture);
const variant = process.argv[4] || '';
const sourceFile = process.argv[5] || 'fixture-source.mp4';
const planFile = process.argv[7] || 'fixture-plan' + variant + '.json', renderFile = process.argv[6] || 'fixture-output' + variant + '.mp4';
await mkdir(output, { recursive: true });
const script = await build({ stdin: { contents: `import { cropFrameAt, cropFrameIndex, cropVideoStyle } from './src/auto-crop'; import { observePresentedFrames } from './src/presented-video-frames'; window.crop={cropFrameAt,cropFrameIndex,cropVideoStyle,observePresentedFrames};`, resolveDir: resolve(dirname(fileURLToPath(import.meta.url)), '..'), loader: 'ts' }, bundle: true, write: false, format: 'iife' });
const plan = JSON.parse(await readFile(resolve(fixture, planFile), 'utf8'));
const implementation = Object.fromEntries(await Promise.all([resolve(fixture,sourceFile),resolve(fixture,renderFile),resolve(fixture,planFile),resolve('frontend/src/auto-crop.ts'),resolve('frontend/src/presented-video-frames.ts'),resolve('ai-server/auto_crop_render.py')].map(async file => [file,createHash('sha256').update(await readFile(file)).digest('hex')])));
const html = `<!doctype html><style>body{margin:0;background:#eee;display:flex;gap:20px}.viewport{width:180px;height:320px;position:relative;overflow:hidden;background:#000}video{position:absolute;width:100%;height:100%;object-fit:fill}</style><div class="viewport" id="preview"><video id="source" src="/source.mp4" muted preload="auto"></video></div><div class="viewport" id="render"><video id="rendered" src="/output.mp4" muted preload="auto"></video></div><script src="/helper.js"></script><script>
const plan=${JSON.stringify(plan)}; const source=document.querySelector('#source');const rendered=document.querySelector('#rendered');const latest={};const waiters={};
const observe=(name,node)=>crop.observePresentedFrames(node,t=>{if(name==='source'){Object.assign(node.style,crop.cropVideoStyle(crop.cropFrameAt(plan,t)));node.dataset.cropFrame=String(crop.cropFrameIndex(plan,t));}latest[name]=t;const wait=waiters[name];if(wait&&(!wait.play||t>=wait.target)){node.pause();delete waiters[name];wait.resolve({time:t,index:name==='source'?crop.cropFrameIndex(plan,t):Math.round(t*30)});}});
window.supported=!!observe('source',source)&&!!observe('rendered',rendered);
window.capture=(name,target,play=false)=>new Promise((resolve,reject)=>{const node=name==='source'?source:rendered;const timeout=setTimeout(()=>{delete waiters[name];reject(Error('video frame timeout '+name+' '+JSON.stringify({target,latest:latest[name],current:node.currentTime,ready:node.readyState,seeking:node.seeking})))},10000);waiters[name]={target,play,resolve:v=>{clearTimeout(timeout);resolve(v)}};if(play){node.currentTime=Math.max(0,target-.15);node.play().catch(reject);}else{const alreadyAtTarget=Math.abs(node.currentTime-target)<.0001;if(alreadyAtTarget&&Number.isFinite(latest[name])){delete waiters[name];clearTimeout(timeout);resolve({time:latest[name],index:name==='source'?crop.cropFrameIndex(plan,latest[name]):Math.round(latest[name]*30)});return;}node.currentTime=target;if(node.readyState>=2&&Math.abs(latest[name]-target)<.0001){delete waiters[name];clearTimeout(timeout);resolve({time:latest[name],index:name==='source'?crop.cropFrameIndex(plan,latest[name]):Math.round(latest[name]*30)});}}});
</script>`;
const server=createServer(async(req,res)=>{
 if(req.url==='/'){res.setHeader('content-type','text/html');return res.end(html)}
 if(req.url==='/helper.js'){res.setHeader('content-type','text/javascript');return res.end(script.outputFiles[0].contents)}
 const file=req.url==='/source.mp4'?sourceFile:req.url==='/output.mp4'?renderFile:null;
 if(!file){res.writeHead(404);return res.end()}
 const path=resolve(fixture,file);const size=(await stat(path)).size;const match=/bytes=(\d+)-(\d*)/.exec(req.headers.range||'');
 const start=match?Number(match[1]):0,end=match&&match[2]?Math.min(Number(match[2]),size-1):size-1;
 res.writeHead(match?206:200,{'content-type':'video/mp4','accept-ranges':'bytes','content-length':end-start+1,...(match?{'content-range':`bytes ${start}-${end}/${size}`}:{})});createReadStream(path,{start,end}).pipe(res);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--autoplay-policy=no-user-gesture-required']});
const page=await browser.newPage({viewport:{width:400,height:340},deviceScaleFactor:1});
const errors=[];page.on('pageerror',e=>errors.push(String(e)));
function marker(buffer){const png=PNG.sync.read(buffer);let x=0,y=0,n=0;for(let py=0;py<png.height;py++)for(let px=0;px<png.width;px++){const i=(py*png.width+px)*4;const[r,g,b]=png.data.subarray(i,i+3);if(r>140&&g<100&&b<100){x+=px;y+=py;n++;}}return n?{x:x/n,y:y/n,pixels:n}:null;}
const rows=[];
try{
 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.waitForFunction(()=>[...document.querySelectorAll('video')].every(v=>v.readyState>=2));
 if(!await page.evaluate(()=>window.supported))throw Error('requestVideoFrameCallback unavailable');
 const tests=[.3,1,11.966667,12,13.466667,13.5,14.966667,15,15.033334,29.9].map(t=>({t,play:false})).concat([{t:2,play:true},{t:14.9,play:true},{t:15.033334,play:true}]);
 for(const test of tests){
  const preview=await page.evaluate(({t,play})=>window.capture('source',t,play),test);
  const rendered=await page.evaluate(t=>window.capture('rendered',t),Math.min((plan.frames.length-1)/30,preview.index/30+.00001));
  const a=await page.locator('#preview').screenshot(),b=await page.locator('#render').screenshot();const ma=marker(a),mb=marker(b);
  const dx=ma&&mb?Math.abs(ma.x-mb.x)/180:null,dy=ma&&mb?Math.abs(ma.y-mb.y)/320:null;
  const cutBoundary=!ma&&!mb&&Math.abs(preview.time-15)<=1/30;
  const row={...test,preview,rendered,previewMarker:ma,renderMarker:mb,dx,dy,targetVisible:!!ma&&!!mb,cutBoundary,pass:(dx!==null&&dy!==null&&dx<=.01&&dy<=.01)&&Math.abs(preview.index-rendered.index)<=1};rows.push(row);
  await writeFile(resolve(output,`browser-${rows.length}-preview.png`),a);await writeFile(resolve(output,`browser-${rows.length}-output.png`),b);
 }
 const result={implementation,pass:errors.length===0&&rows.every(r=>r.pass),errors,rows};await writeFile(resolve(output,'browser-parity.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({pass:result.pass,samples:rows.length,maxDx:Math.max(...rows.map(r=>r.dx??1)),maxDy:Math.max(...rows.map(r=>r.dy??1)),output}));if(!result.pass)process.exitCode=1;
}catch(error){await writeFile(resolve(output,'browser-failure.json'),JSON.stringify({error:String(error),rows,errors},null,2));throw error;}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
