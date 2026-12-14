// Test-only IPC receives the opener handoff entirely in parent/child memory.
// No login URL is written to disk, sent through the public socket, or logged.
import { runNative } from '../../src/native-runner.mjs';
import { loadLaunchPlatform } from '../../src/platform/launch-platform.mjs';
import { startBrowserEntry } from '../../src/platform/browser-entry.mjs';
const config=JSON.parse(process.argv[2]);
const platform=await loadLaunchPlatform(config.upstreamRoot);
let root;
const runProfile=platform.runProfile;
platform.runProfile=async options=>{const result=await runProfile(options);root=result.ctx;return result;};
await runNative(config,{platform,startBrowserEntry:(ctx,value)=>startBrowserEntry(ctx,value,{open:async url=>{process.send?.({type:'opened',url});}})});
process.send?.({type:'ready',pid:process.pid});
process.once('SIGTERM',()=>{if(process.connected)process.disconnect();});
let pending=Promise.resolve();
process.on('message',message=>{
 if(message?.type!=='flush'&&(message?.type!=='reload'||!['credentials','authentication-token'].includes(message.plugin)))return;
 pending=pending.then(async()=>{
  try {if(message.type==='flush'){await root.get('sessionPersistence').flush();process.send?.({type:'flushed',id:message.id});return;}const loader=root.get('loader');const entry=loader.resolve(`include:${message.plugin}`);await entry.update({disabled:true});await loader.await();await entry.update({disabled:false});await loader.await();process.send?.({type:'reloaded',id:message.id});}
  catch{process.send?.({type:'failed',id:message.id});}
 }).catch(()=>{});
});
