import {spawn} from 'node:child_process';
import {mkdir,writeFile,readFile,unlink} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {canonicalWorkspace,serviceAuthenticationProof} from '../dist/normal-connection-protocol.js';
import {NativeTaskApi} from '../dist/native-task-api.js';
const executable=process.argv[2];if(!executable)throw Error('Usage: node scripts/test-native-supervision.mjs <absolute OpenCode executable> [legacy]');
const root=resolve('.lab/native-supervision/load-smoke-'+Date.now()),privateDirectory=join(root,'private'),config=join(root,'config');
for(const p of [root,privateDirectory,config,join(root,'tmp'),join(root,'data'),join(root,'cache'),join(root,'state')])await mkdir(p,{recursive:true});
const listener=createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const port=listener.address().port;await new Promise(r=>listener.close(r));
const password=randomBytes(32).toString('hex'),launchKey=randomBytes(32).toString('hex'),authorization='Basic '+Buffer.from('opencode:'+password).toString('base64');
const binding={integrationId:randomBytes(32).toString('hex'),serviceId:randomBytes(32).toString('hex'),workspace:canonicalWorkspace(root),serviceOrigin:'http://127.0.0.1:'+port};
const bootstrap={schemaVersion:1,kind:'normal-gui-launch',binding,launchKey,identityKey:randomBytes(32).toString('hex'),privateDirectory,authenticationProof:serviceAuthenticationProof(launchKey,binding,authorization)};
const fixture=join(root,'fixture');await mkdir(fixture,{recursive:true});
for(const name of ['tools.json','call.json','call-result.json'])try{await unlink(join(root,name));}catch(e){if(e.code!=='ENOENT')throw e;}
await writeFile(join(fixture,'server.js'),`import {writeFile,readFile,unlink} from 'node:fs/promises';export default {id:'supervisor-native-load-fixture',async setup(ctx){await ctx.tool.transform(editor=>{void writeFile(${JSON.stringify(join(root,'tools.json'))},JSON.stringify({tools:editor.list().map(t=>t.id),capabilities:{hook:typeof ctx.tool.hook,synthetic:typeof ctx.session.synthetic}}));});let busy=false;const timer=setInterval(async()=>{if(busy)return;let call;try{call=JSON.parse(await readFile(${JSON.stringify(join(root,'call.json'))},'utf8'));}catch{return;}busy=true;await unlink(${JSON.stringify(join(root,'call.json'))});try{const tool=(await ctx.tool.list()).find(t=>t.id===call.tool);const result=await tool.execute(call.input,{sessionID:call.sessionID,messageID:call.messageID,id:call.id,agent:'build',signal:new AbortController().signal,progress:async()=>{}});await writeFile(${JSON.stringify(join(root,'call-result.json'))},JSON.stringify({ok:true,result}));}catch(error){await writeFile(${JSON.stringify(join(root,'call-result.json'))},JSON.stringify({ok:false,error:String(error)}));}finally{busy=false;}},200);return()=>clearInterval(timer);}};`);
await writeFile(join(config,'opencode.json'),JSON.stringify({agent:{smoke:{mode:'subagent',model:'supervisor-fixture-disabled/disabled',permission:{'*':'deny'}}},plugins:[{package:pathToFileURL(resolve('.')).href,options:{normalGui:{enabled:true}}},{package:pathToFileURL(fixture).href}]}));
const inherited=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/KEY|TOKEN|SECRET|PASSWORD|AUTH|^OPENCODE_/i.test(name)));
let output='';const child=spawn(executable,['serve','--hostname','127.0.0.1','--port',String(port)],{cwd:root,windowsHide:true,env:{...inherited,OPENCODE_CONFIG_DIR:config,OPENCODE_CONFIG:join(config,'opencode.json'),XDG_CONFIG_HOME:config,XDG_DATA_HOME:join(root,'data'),XDG_CACHE_HOME:join(root,'cache'),XDG_STATE_HOME:join(root,'state'),TEMP:join(root,'tmp'),TMP:join(root,'tmp'),TMPDIR:join(root,'tmp'),OPENCODE_SERVER_USERNAME:'opencode',OPENCODE_SERVER_PASSWORD:password,OPENCODE_GUI_SUPERVISOR_BINDING:JSON.stringify(bootstrap)}});
child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
try{
 let ready=false;
 for(let i=0;i<45;i++){if(child.exitCode!==null)throw Error('Isolated service exited '+child.exitCode);try{const response=await fetch(binding.serviceOrigin+'/api/agent?directory='+encodeURIComponent(root),{headers:{authorization},signal:AbortSignal.timeout(3000)});if(response.ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}
 if(!ready)throw Error('Isolated service did not become ready');
 let result;for(let i=0;i<40;i++){try{result=JSON.parse(await readFile(join(root,'tools.json'),'utf8'));if(result.tools.includes(process.argv[3]==='legacy'?'supervisor_dispatch':'supervisor_native_status'))break;}catch{}await new Promise(r=>setTimeout(r,300));}
 console.log(JSON.stringify({capabilities:result?.capabilities,nativeStatus:result?.tools.includes('supervisor_native_status'),nativeAck:result?.tools.includes('supervisor_native_ack'),legacyDispatch:result?.tools.includes('supervisor_dispatch'),nativeSubagent:result?.tools.includes('subagent')}));
 if(process.argv[3]==='legacy'){
   if(result?.tools.includes('supervisor_native_status')||!result?.tools.includes('supervisor_dispatch'))throw Error('Legacy compatibility path not active');
 }else{
 if(!result?.tools.includes('supervisor_native_status')||result.tools.includes('supervisor_dispatch'))throw Error('Native supervision not active');
 const api=new NativeTaskApi({baseUrl:binding.serviceOrigin,directory:root,authorization,isCurrent:()=>true});await api.probe();
 const request=async(path,body)=>{const response=await fetch(binding.serviceOrigin+path,{method:body?'POST':'GET',headers:{authorization,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(10000)});if(!response.ok)throw Error(path+' HTTP '+response.status+' '+(await response.text()).slice(0,500));return response.status===204?undefined:response.json();};
 const created=await request('/api/session',{location:{directory:root},agent:'build',permissions:[{action:'*',resource:'*',effect:'allow'}]}),info=created.data;
 const id='ses_'+randomBytes(12).toString('hex'),rootId='msg_'+randomBytes(12).toString('hex'),assistantId='msg_'+randomBytes(12).toString('hex'),now=Date.now();
 const model={providerID:'supervisor-fixture-disabled',id:'disabled'};
 const imported=await request('/api/experimental/session/import',{info:{...info,id,model},messages:[{id:rootId,type:'user',text:'Isolated native supervision smoke',metadata:{ocUiTask:{version:1,sessionId:id,taskId:rootId}},time:{created:now}},{id:assistantId,type:'assistant',agent:'build',model,content:[{type:'tool',id:'call_native_fixture',name:'subagent',state:{status:'completed',input:{agent:'build',description:'Native smoke',prompt:'Return done'},content:[{type:'text',text:'Fixture seed'}],metadata:{}},time:{created:now+1,completed:now+2}}],finish:'stop',time:{created:now+1,completed:now+2}}],location:{directory:root}});
 console.log(JSON.stringify({imported:!!imported.data?.id,sessionMatches:imported.data?.id===id}));
 await api.session(id);if(!await api.hasGuiTask(id,rootId))throw Error('GUI routing root verification failed');console.log(JSON.stringify({guiRoutingRootVerified:true}));const page=await api.messagePage(id);console.log(JSON.stringify({messages:page.data.map(m=>({id:m.id,type:m.type})),jobs:await api.jobs(id)}));
 await writeFile(join(root,'call.json'),JSON.stringify({tool:'subagent',sessionID:id,messageID:assistantId,id:'call_native_fixture',input:{agent:'smoke',description:'Native smoke',prompt:'Return DONE; do not call tools.'}}));
 let called;for(let i=0;i<50;i++){try{called=JSON.parse(await readFile(join(root,'call-result.json'),'utf8'));break;}catch{}await new Promise(r=>setTimeout(r,200));}
 console.log(JSON.stringify({nativeCallAccepted:called?.ok===true,childSessionId:called?.result?.metadata?.sessionID}));if(!called?.ok)throw Error('Native wrapped dispatch failed: '+called?.error);
 const childInfo=await api.session(called.result.metadata.sessionID);if(childInfo.parentID!==id)throw Error('Native result belongs to a different invocation');
 const queuedTask=async task=>request('/api/session/'+childInfo.id+'/prompt',{text:'<oc-ui-internal>\n'+JSON.stringify({version:1,sessionId:id,taskId:task})+'\nPrivate routing\n</oc-ui-internal>\nIsolated queued follow-up',delivery:'queue',resume:false});
 const ownedInput=(await queuedTask(rootId)).data,foreignInput=(await queuedTask('msg_otherRoot')).data;
 const cleared=await api.cancelTaskInputs(childInfo.id,id,rootId);
 if(!cleared.cancelledIds.includes(ownedInput.id)||!cleared.retainedIds.includes(foreignInput.id))throw Error('Scoped recovery inbox cleanup mismatch');
 await api.cancelInbox(childInfo.id,foreignInput.id);
 console.log(JSON.stringify({ownedFollowupCancelled:true,foreignFollowupRetained:true}));

 const noticeId='msg_'+randomBytes(12).toString('hex');
 await request('/api/session/'+id+'/synthetic',{id:noticeId,text:'Isolated queue contract check',delivery:'queue',resume:false,metadata:{source:'supervisor',alertId:'fixture_alert'}});
 const queued=await api.alertDelivery(id,noticeId);if(!queued?.queued||queued.record.delivery!=='queue')throw Error('Synthetic alert was not queued');
 await api.cancelInbox(id,noticeId);if(await api.alertDelivery(id,noticeId))throw Error('Queued synthetic cancellation failed');
 console.log(JSON.stringify({syntheticQueued:true,syntheticCancelled:true,parentIdentityVerified:true}));
 }
}finally{child.kill();await new Promise(r=>child.once('exit',r));await writeFile(join(root,'startup.log'),output.replaceAll(password,'[redacted]').replaceAll(launchKey,'[redacted]'));}
