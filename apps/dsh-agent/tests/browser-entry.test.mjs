import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, chmod, lstat, mkdir, symlink, writeFile, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createConnection, createServer } from 'node:net';
import { EventEmitter } from 'node:events';
import { startBrowserEntry, requestBrowserEntry, browserEntryEndpoint, openNativeBrowserEntry } from '../src/platform/browser-entry.mjs';

async function fixture(t, options = {}) {
  const dataRoot = await mkdtemp('/tmp/johnason-browser-test-');
  const disposers = [], opened = [];
  const server = { getOrigin: () => 'http://127.0.0.1:39383' };
  const services = { loader: {}, webServer: server, webApp: { getAdvertisedUrl: () => 'http://127.0.0.1:39383/' } };
  const ctx = { get:name => services[name], effect:callback => disposers.push(callback()),
    emit(source, name, base, entries) { assert.equal(source,services.webServer); assert.equal(name,'webserver/entry-url'); entries.push({open:true,url:base+'#token=synthetic-auth-canary'}); } };
  const config = { mode:'web',dataRoot };
  const open = async url => { opened.push(url); };
  const host = await startBrowserEntry(ctx,config,{open,...options});
  t.after(async () => { for (const dispose of disposers.reverse()) await dispose(); });
  return {ctx,config,services,opened,host,identity:{dataRoot,pid:process.pid},disposers};
}
function send(path, frame) {
  return new Promise((resolve,reject) => {
    const socket=createConnection(path); let output='';
    socket.setTimeout(2000,()=>socket.destroy(Error('test timeout')));
    socket.once('connect',()=>socket.end(frame)); socket.on('data',chunk=>output+=chunk);
    socket.once('end',()=>resolve(output)); socket.once('error',reject);
  });
}
test('owner-only channel opens the official entry without returning any URL or token', async t=>{
  const f=await fixture(t); const endpoint=f.host.endpoint;
  assert.ok(Buffer.byteLength(endpoint.path)<=100);
  assert.equal((await lstat(endpoint.path)).mode&0o777,0o600);
  for(const directory of [dirname(endpoint.path),dirname(dirname(endpoint.path)),dirname(dirname(dirname(endpoint.path)))]) assert.equal((await lstat(directory)).mode&0o777,0o700);
  const result=await requestBrowserEntry(f.identity);
  assert.deepEqual(result,{status:'opened',pid:process.pid});
  assert.equal(f.opened.length,1); assert.ok(f.opened[0].includes('#token='));
  assert.equal(JSON.stringify(result).includes('canary'),false);
});
test('fixed single request rejects arbitrary URL, commands, duplicate and oversized frames', async t=>{
  const f=await fixture(t);
  for(const payload of ['OPEN http://evil.invalid\n','OPEN\nOPEN\n','{"action":"open","url":"http://evil.invalid"}\n','x'.repeat(10000),'OP']) {
    const result=await send(f.host.endpoint.path,payload).catch(()=> 'connection closed');
    assert.equal(result.includes('opened'),false); assert.equal(result.includes('canary'),false);
  }
  assert.equal(f.opened.length,0);
});
test('a second simultaneous request cannot cause concurrent browser launches', async t=>{
  let finish;const pending=new Promise(resolve=>finish=resolve); let count=0;
  const f=await fixture(t,{open:async()=>{count++;await pending;}});
  const first=requestBrowserEntry(f.identity);
  while(count===0)await new Promise(resolve=>setTimeout(resolve,5));
  await assert.rejects(requestBrowserEntry(f.identity),/unavailable/);
  finish(); await first; assert.equal(count,1);
});
test('endpoint ownership, permission, symlink and stale file failures preserve files', async t=>{
  const f=await fixture(t);
  await assert.rejects(browserEntryEndpoint(f.identity,{owner:process.getuid()+1}));
  await chmod(f.host.endpoint.path,0o666);
  await assert.rejects(requestBrowserEntry(f.identity),/unavailable/);
  await chmod(f.host.endpoint.path,0o600);
  const other=await mkdtemp('/tmp/johnason-browser-unsafe-');
  const endpoint=await browserEntryEndpoint({dataRoot:other,pid:process.pid},{create:true});
  const marker=join(other,'marker');await writeFile(marker,'preserve');await symlink(marker,endpoint.path);
  await assert.rejects(startBrowserEntry({...f.ctx},{mode:'web',dataRoot:other}),/Invalid/).catch(error=>{throw error;});
  assert.equal(await readFile(marker,'utf8'),'preserve'); assert.equal((await lstat(endpoint.path)).isSymbolicLink(),true);
});
test('normal root disposal closes only its endpoint and preserves private directories', async t=>{
  const f=await fixture(t); const directory=dirname(f.host.endpoint.path);
  const same=await startBrowserEntry(f.ctx,f.config,{open:async()=>assert.fail('duplicate')});
  assert.equal(same,f.host); await f.host.stop();
  await assert.rejects(requestBrowserEntry(f.identity,{timeoutMs:100}),/unavailable/);
  assert.equal((await lstat(directory)).isDirectory(),true);
});
test('non-web or missing services never create a browser control endpoint', async()=>{
  const ctx={get:()=>undefined,effect:()=>assert.fail('no lifecycle registration')};
  assert.equal(await startBrowserEntry(ctx,{mode:'headless',dataRoot:'/not-created'}),undefined);
  assert.equal(await startBrowserEntry(ctx,{mode:'web',dataRoot:'/not-created'}),undefined);
});
test('OS opener errors do not expose entry URL, token, stdout or stderr', async t=>{
  const f=await fixture(t,{open:async url=>{throw Error(url+' secret-canary-stderr');}});
  await assert.rejects(requestBrowserEntry(f.identity),error=>!error.message.includes('canary')&&!error.message.includes('token')&&!error.message.includes('http'));
});
test('public origin, foreign origin and unsigned entry cannot be opened', async()=>{
  let opened=0;
  for(const variant of ['public','foreign','unsigned']){
    const ctx={get(name){return name==='webServer'?{getOrigin:()=> 'http://127.0.0.1:39383'}:{getAdvertisedUrl:()=> variant==='public'?'https://public.invalid/':'http://127.0.0.1:39383/'};},emit(_server,_name,base,entries){entries.push({open:true,url:variant==='foreign'?'https://other.invalid/#token=canary':base});}};
    await assert.rejects(openNativeBrowserEntry(ctx,{open:async()=>opened++}),/unavailable/);
  }
  assert.equal(opened,0);
});

test('test-browser and login-exchange failures suppress login URL canaries', async () => {
  const { safeEntryNavigation,safeEntryAuthentication,safeEntryOrigin }=await import('./fixtures/browser-entry-client.mjs');
  const canary='synthetic-entry-canary'; const failure=()=>{throw Error('http://127.0.0.1/?token='+canary);};
  const safe=error=>!error.message.includes(canary)&&!error.message.includes('http');
  await assert.rejects(safeEntryNavigation({goto:failure},'unused'),safe);
  await assert.rejects(safeEntryAuthentication(failure,'unused','unused'),safe);
  assert.throws(()=>safeEntryOrigin('invalid:'+canary,'http://127.0.0.1'),safe);
});

test('a root disposed during endpoint setup closes the listener and clears ownership', async t=>{
  const f=await fixture(t); const dataRoot=await mkdtemp('/tmp/johnason-browser-disposed-');
  const ctx={...f.ctx,effect(){throw Error('INACTIVE_EFFECT');}};
  await assert.rejects(startBrowserEntry(ctx,{mode:'web',dataRoot},{open:async()=>assert.fail('must not open')}),/Invalid/);
  await assert.rejects(requestBrowserEntry({dataRoot,pid:process.pid},{timeoutMs:100}),/unavailable/);
  // A stale WeakMap handle would incorrectly bypass this second lifecycle check.
  await assert.rejects(startBrowserEntry(ctx,{mode:'web',dataRoot},{open:async()=>assert.fail('must not open')}),/Invalid/);
});

test('the client rejects wrong process replies, credential-bearing replies and silent endpoints', async t=>{
 for(const response of [JSON.stringify({status:'opened',pid:process.pid+1,profile:'wrong'})+'\n','http://127.0.0.1/?token=synthetic-reply-canary',undefined]){
  const dataRoot=await mkdtemp('/tmp/johnason-browser-fake-');const identity={dataRoot,pid:process.pid};
  const endpoint=await browserEntryEndpoint(identity,{create:true});const sockets=new Set();
  const server=createServer({allowHalfOpen:true},socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('data',()=>{if(response!==undefined)socket.end(response);});});
  await new Promise(resolve=>server.listen(endpoint.path,resolve));await chmod(endpoint.path,0o600);
  t.after(async()=>{for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));});
  await assert.rejects(requestBrowserEntry(identity,{timeoutMs:100}),error=>error.message.includes('unavailable')&&!error.message.includes('canary')&&!error.message.includes('http'));
 }
});

test('reloading onto a different listener origin cannot retarget the desktop entry', async t=>{
 const f=await fixture(t);
 f.services.webServer={getOrigin:()=> 'http://127.0.0.1:39384'};
 f.services.webApp={getAdvertisedUrl:()=> 'http://127.0.0.1:39384/'};
 await assert.rejects(requestBrowserEntry(f.identity),/unavailable/);assert.equal(f.opened.length,0);
});

test('a verified host can finish starting its private endpoint within the total deadline', async t=>{
 const f=await fixture(t),dataRoot=await mkdtemp('/tmp/johnason-browser-starting-');
 const started=performance.now();
 const pending=requestBrowserEntry({dataRoot,pid:process.pid},{timeoutMs:1000}).then(value=>({value}),error=>({error}));
 await new Promise(resolve=>setTimeout(resolve,80));
 await startBrowserEntry({...f.ctx},{mode:'web',dataRoot},{open:async url=>f.opened.push(url)});
 const outcome=await pending;
 assert.ok(!outcome.error,'A matching host with a not-yet-created endpoint must wait briefly for readiness');
 assert.deepEqual(outcome.value,{status:'opened',pid:process.pid});assert.equal(f.opened.length,1);
 assert.ok(performance.now()-started<1000,'Readiness must share the request deadline');
});

test('connection startup errors retry before OPEN but issue the operation only once', async t=>{
 const f=await fixture(t);let attempts=0;
 const connect=path=>{
  attempts++;
  if(attempts>2)return createConnection(path);
  const socket=new EventEmitter();socket.destroy=()=>socket.emit('close');socket.end=()=>assert.fail('A refused connection cannot send OPEN');
  const code=attempts===1?'ENOENT':'ECONNREFUSED';
  queueMicrotask(()=>socket.emit('error',Object.assign(Error('synthetic-startup-canary'),{code})));return socket;
 };
 assert.deepEqual(await requestBrowserEntry(f.identity,{timeoutMs:1000,connect}),{status:'opened',pid:process.pid});
 assert.equal(attempts,3);assert.equal(f.opened.length,1);
});
test('an unsafe IPC parent fails immediately instead of becoming a startup retry', async t=>{
 const f=await fixture(t);await chmod(dirname(f.host.endpoint.path),0o755);let attempts=0;
 const started=performance.now();
 await assert.rejects(requestBrowserEntry(f.identity,{timeoutMs:1000,connect:()=>{attempts++;throw Error('must not connect');}}),/unavailable/);
 assert.equal(attempts,0);assert.ok(performance.now()-started<300,'Unsafe parents must not consume the readiness deadline');
 assert.equal(f.opened.length,0);
});
test('a connection lost after OPEN is never retried', async t=>{
 const dataRoot=await mkdtemp('/tmp/johnason-browser-once-'),identity={dataRoot,pid:process.pid};
 const endpoint=await browserEntryEndpoint(identity,{create:true});let connections=0,requests=0;
 const server=createServer(socket=>{connections++;socket.on('error',()=>{});socket.once('data',()=>{requests++;socket.destroy();});});
 await new Promise(resolve=>server.listen(endpoint.path,resolve));await chmod(endpoint.path,0o600);
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 await assert.rejects(requestBrowserEntry(identity,{timeoutMs:1000}),/unavailable/);
 assert.equal(connections,1);assert.equal(requests,1);
});
test('startup waiting and a trickling reply share one absolute deadline', async t=>{
 const dataRoot=await mkdtemp('/tmp/johnason-browser-budget-'),identity={dataRoot,pid:process.pid};
 const started=performance.now();let finished;
 const pending=requestBrowserEntry(identity,{timeoutMs:220}).then(value=>({value}),error=>{finished=performance.now();return {error};});
 await new Promise(resolve=>setTimeout(resolve,80));
 const endpoint=await browserEntryEndpoint(identity,{create:true});const sockets=new Set(),timers=new Set();let requests=0;
 const server=createServer({allowHalfOpen:true},socket=>{sockets.add(socket);socket.on('error',()=>{});socket.once('data',()=>{requests++;const timer=setInterval(()=>socket.write('x'),20);timers.add(timer);socket.once('close',()=>{clearInterval(timer);timers.delete(timer);});});});
 await new Promise(resolve=>server.listen(endpoint.path,resolve));await chmod(endpoint.path,0o600);
 t.after(async()=>{for(const timer of timers)clearInterval(timer);for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));});
 const outcome=await pending;assert.ok(outcome.error,'An incomplete response must fail');
 assert.ok(finished-started>=180&&finished-started<350,'Retries and response traffic must not extend the total deadline');
 assert.equal(requests,1);
});
test('an endpoint appearing after the deadline never receives a late OPEN', async t=>{
 const f=await fixture(t),dataRoot=await mkdtemp('/tmp/johnason-browser-too-late-');
 const pending=requestBrowserEntry({dataRoot,pid:process.pid},{timeoutMs:70}).then(value=>({value}),error=>({error}));
 await new Promise(resolve=>setTimeout(resolve,120));
 await startBrowserEntry({...f.ctx},{mode:'web',dataRoot},{open:async url=>f.opened.push(url)});
 assert.ok((await pending).error);await new Promise(resolve=>setTimeout(resolve,80));assert.equal(f.opened.length,0);
});
