import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, readdir, readFile, lstat, access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { resolveLaunch } from '../src/launch-config.mjs';
import { nativeLoaderOptions } from '../src/platform/runtime.mjs';
import { requestBrowserEntry } from '../src/platform/browser-entry.mjs';
import { authenticateWeb } from './fixtures/native-web-client.mjs';
import { safeEntryNavigation, safeEntryAuthentication, safeEntryOrigin } from './fixtures/browser-entry-client.mjs';
const repoRoot=fileURLToPath(new URL('../../..',import.meta.url));
const require=createRequire(new URL('../../../third_party/deepseek-harness/apps/cli/package.json',import.meta.url));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function fingerprint(root){
 const items=[];async function visit(path){for(const name of(await readdir(path)).sort()){const child=join(path,name),stat=await lstat(child);if(stat.isDirectory())await visit(child);else if(stat.isFile())items.push([child,createHash('sha256').update(await readFile(child)).digest('hex')]);}}
 await visit(join(root,'sessions'));return JSON.stringify(items);
}
async function recognized(client,t){
 const WS=(await import(require.resolve('ws'))).default;const socket=new WS(client.origin.replace('http:','ws:')+'/api/remote.mux',{headers:{cookie:client.cookie,origin:client.origin}});const streamId=randomUUID();
 const closed=new Promise(resolve=>socket.once('close',resolve));t.after(()=>{if(socket.readyState!==WS.CLOSED)socket.terminate();});
 const presence=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Presence timeout')),10000);socket.once('error',()=>{clearTimeout(timer);reject(Error('Presence failed'));});socket.once('open',()=>socket.send(JSON.stringify({type:'open',streamId,endpoint:'deviceHub/presence',payload:{args:{}}})));socket.on('message',bytes=>{const f=JSON.parse(bytes);if(f.streamId===streamId&&f.type==='item'){clearTimeout(timer);resolve(f.value);}});});
 await client.rpc('deviceHub/reportRecognition',{source:presence.recognition,evidence:randomUUID()});const list=await client.rpc('deviceHub/list',{});assert.ok(list.currentDeviceId);return {id:list.currentDeviceId,closed,isOpen:()=>socket.readyState===WS.OPEN};
}
test('native browser reopen authorizes fresh Chromium contexts without restarting host or changing history', {timeout:100000}, async t=>{
 const dataRoot=await mkdtemp('/tmp/dsh-entry-native-');const probe=createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
 const launch=resolveLaunch(['web','--data-dir',dataRoot,'--workspace',dataRoot,'--port',String(port),'--no-open'],{repoRoot,homeDir:dataRoot,env:{PATH:process.env.PATH,HOME:dataRoot,TMPDIR:dataRoot},nodeVersion:process.versions.node});
 const {hook,tsconfig}=nativeLoaderOptions(launch.upstreamRoot);const child=spawn(process.execPath,['--import',hook,fileURLToPath(new URL('./fixtures/native-browser-entry-host.mjs',import.meta.url)),JSON.stringify({...launch,env:undefined})],{cwd:dataRoot,env:{...launch.env,TSX_TSCONFIG_PATH:tsconfig},stdio:['ignore','pipe','pipe','ipc']});
 let rawOutput='',nextOpen;const ready=new Promise(resolve=>child.on('message',m=>{if(m?.type==='ready')resolve();}));
 child.on('message',message=>{if(message?.type==='opened')nextOpen?.(message.url);});
 child.stdout.on('data',bytes=>{rawOutput+=bytes;});child.stderr.on('data',bytes=>{rawOutput+=bytes;});
 const exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));const stop=async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');return exited;};t.after(stop);
 let startupTimer;try{await Promise.race([ready,new Promise((_,reject)=>{startupTimer=setTimeout(()=>reject(Error('Native entry host did not become ready')),30000);})]);}finally{clearTimeout(startupTimer);}
 const origin=`http://127.0.0.1:${port}`,identity={dataRoot,pid:child.pid};
 const manager=await safeEntryAuthentication(authenticateWeb,rawOutput,origin);const workspace=await manager.rpc('workspace/create',{request:{path:dataRoot}});const created=await manager.rpc('session/create',{request:{workspaceId:workspace.workspace.workspaceId}});await manager.rpc('session/rename',{request:{sessionId:created.sessionId,title:'Browser re-open continuity'}});
 async function flush(){
  const id=randomUUID();let timer;
  await new Promise((resolve,reject)=>{const handler=m=>{if(m.id!==id)return;child.off('message',handler);clearTimeout(timer);m.type==='flushed'?resolve():reject(Error('Native persistence flush failed'));};child.on('message',handler);timer=setTimeout(()=>{child.off('message',handler);reject(Error('Native persistence flush timeout'));},10000);child.send({type:'flush',id});});
 }
 // The new test session is intentionally written during setup. Use the public
 // persistence barrier before taking a byte-level baseline, not an arbitrary delay.
 await flush();const before=await fingerprint(dataRoot);const a=await recognized(manager,t);
 const {chromium}=await import('playwright-core');const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});t.after(()=>browser.close());
 async function reopen(){await pause(800);const urlPromise=new Promise(resolve=>nextOpen=resolve);const result=await requestBrowserEntry(identity);assert.deepEqual(result,{status:'opened',pid:child.pid});const url=await urlPromise;safeEntryOrigin(url,origin);return url;}
 const context=await browser.newContext();const page=await context.newPage();assert.equal((await page.goto(origin)).status(),401);
 let url=await reopen();const response=await safeEntryNavigation(page,url);assert.equal(response.status(),200);assert.ok(new URL(page.url()).search === '', 'Native login query must be removed without logging its value');await page.waitForLoadState('domcontentloaded');
 const victim=await safeEntryAuthentication(authenticateWeb,'dsh web: '+url,origin);url=undefined;const b=await recognized(victim,t);assert.notEqual(a.id,b.id);
 const wrong=await manager.fetch('/api/deviceHub/list',{method:'POST',headers:{origin:'http://wrong.invalid','content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:randomUUID(),method:'deviceHub/list',payload:{args:{}}})});assert.equal(wrong.status,403);
 assert.equal(b.isOpen(),true);await manager.rpc('deviceHub/requestLogout',{deviceId:b.id});let closedTimer;try{await Promise.race([b.closed,new Promise((_,reject)=>{closedTimer=setTimeout(()=>reject(Error('Revoked transport remained open')),10000);})]);}finally{clearTimeout(closedTimer);}
 assert.equal((await victim.fetch('/')).status,401);assert.equal((await manager.fetch('/')).status,200);
 for(const plugin of ['credentials','authentication-token']){
  const id=randomUUID();let timer;await new Promise((resolve,reject)=>{const handler=m=>{if(m.id!==id)return;child.off('message',handler);clearTimeout(timer);m.type==='reloaded'?resolve():reject(Error('Reload failed'));};child.on('message',handler);timer=setTimeout(()=>{child.off('message',handler);reject(Error('Reload timeout'));},15000);child.send({type:'reload',id,plugin});});
  assert.equal((await victim.fetch('/')).status,401);
 }
 const second=await browser.newContext();const secondPage=await second.newPage();assert.equal((await secondPage.goto(origin)).status(),401);url=await reopen();assert.equal((await safeEntryNavigation(secondPage,url)).status(),200);url=undefined;
 assert.equal(child.exitCode,null,'Same host must remain alive');assert.equal((await fetch(origin)).status,401,'No anonymous access exemption');
 await manager.history(created.sessionId);await flush();assert.equal(await fingerprint(dataRoot),before,'Every stored history artifact must remain unchanged');await assert.rejects(access(join(dataRoot,'vault.enc')),{code:'ENOENT'});
 await browser.close();assert.deepEqual(await stop(),{code:0,signal:null});await assert.rejects(requestBrowserEntry(identity,{timeoutMs:100}),/unavailable/);rawOutput='';
 t.diagnostic('Native entry: fresh browser 401→200, provider reload, revocation, Origin, same PID and unchanged history passed');
});
