import { snapshotFromV2 } from '../src/v2-observation.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,readFile,writeFile,realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { NativeLedger } from '../src/native-ledger.ts';
import { NativeSupervision, type NativeCall, type NativeSessionPort } from '../src/native-supervision.ts';
import { NativeTaskApi, type NativeJob } from '../src/native-task-api.ts';
import { Supervisor } from '../src/supervisor.ts';
import { FakeApi,FakeClock,snapshot } from './helpers.ts';
const integration='a'.repeat(64),key='b'.repeat(64);
class NativeApi extends NativeTaskApi {
  rows=new Map<string,Record<string,unknown>[]>();
  jobRows:NativeJob[]=[];
  deliveries=new Map<string,{queued:boolean;record:Record<string,unknown>}>();
  inputRows=new Map<string,{id:string;delivery:string;createdAt:number}[]>();
  constructor(){super({baseUrl:'http://127.0.0.1:42000',directory:process.cwd(),authorization:'',isCurrent:()=>true});}
  override async probe(){}
  override async session(id:string){return {id,parentID:id==='ses_parent'?undefined:'ses_parent',location:{directory:process.cwd()}};}
  override async messagePage(id:string,cursor?:string,_signal?:AbortSignal,limit=6){const data=[...(this.rows.get(id)??[])].reverse(),offset=Number(cursor??0),rows=data.slice(offset,offset+limit);return {data:rows,...(offset+rows.length<data.length?{next:String(offset+rows.length)}:{})};}
  override async jobs(id:string){return this.jobRows.filter(j=>j.sessionID===id||j.childSessionID===id);}
  override async pendingInputs(id:string){return this.inputRows.get(id)??[];}
  override async cancelTaskInputs(id:string){return {cancelledIds:[],retainedIds:(this.inputRows.get(id)??[]).map(row=>row.id)};}
  override async hasGuiTask(parent:string,root:string){const row=this.rows.get(parent)?.find(r=>r.id===root);const task=(row?.metadata as {ocUiTask?:{version:number;sessionId:string;taskId:string}}|undefined)?.ocUiTask;return row?.type==='user'&&task?.version===1&&task.sessionId===parent&&task.taskId===root;}
  override async alertDelivery(_parent:string,id:string){return this.deliveries.get(id);}
}
async function fixture(recoveryNow?:()=>number){
  const directory=await realpath(await mkdtemp(join(tmpdir(),'native-supervision-'))),ledger=await NativeLedger.load(directory,integration,key),nativeApi=new NativeApi(),legacyApi=new FakeApi(),clock=new FakeClock(),supervisor=new Supervisor(legacyApi,clock);
  const native=new NativeSupervision(ledger,nativeApi,supervisor,recoveryNow),sent:Record<string,unknown>[]=[],cancelled:string[]=[];
  const observe=legacyApi.observe.bind(legacyApi);legacyApi.observe=async id=>structuredClone(await observe(id));
  const port:NativeSessionPort={synthetic:async input=>{sent.push(input);const result={id:input.id,sessionID:input.sessionID,type:'synthetic',delivery:input.delivery,payload:{metadata:input.metadata}};nativeApi.deliveries.set(input.id,{queued:true,record:result});return result;},inbox:{cancel:async input=>{cancelled.push(input.inboxID);nativeApi.deliveries.delete(input.inboxID);}}};
  await native.enable(port);
  const ctx:NativeCall={sessionID:'ses_parent',messageID:'msg_assistantA',id:'call_A',agent:'researcher',signal:new AbortController().signal,progress:async()=>{}};
  nativeApi.rows.set('ses_parent',[{id:'msg_A',type:'user'},{id:ctx.messageID,type:'assistant'}]);
  legacyApi.snapshots.set('ses_child',snapshot('ses_child',{messageIds:['msg_childInput'],activity:['first']}));
  return {directory,ledger,nativeApi,legacyApi,clock,supervisor,native,ctx,port,sent,cancelled,close:async()=>{native.dispose();await rm(directory,{recursive:true,force:true});}};
}
const input={agent:'coder',description:'Implement parser',prompt:'Authorized fixture'};

const historical=(i:number)=>({
  taskId:'task_'+i,attemptId:'attempt_'+i,parentSessionId:'ses_parent',rootId:'msg_root_'+i,
  assistantId:'msg_assistant_'+i,callId:'call_'+i,childSessionId:'ses_child_'+i,
  title:'Finished',agent:'coder',submission:'accepted' as const,jobSeen:true,settled:true
});

test('a full v1 ledger admits the 257th dispatch, preserves late reports and rejects replay after reload',async()=>{
  const f=await fixture();try{
    await f.ledger.update(s=>s.invocations.push(...Array.from({length:256},(_,i)=>historical(i))));
    const native=new NativeSupervision(await NativeLedger.load(f.directory,integration,key),f.nativeApi,new Supervisor(f.legacyApi,f.clock));
    try{
      await native.enable(f.port);
      let count=0;
      const run=native.wrap(async()=>{count++;return {content:'ok',metadata:{sessionID:'ses_child'}};});
      await run(input,f.ctx);
      await native.tick();
      assert.equal(count,1);
      const state=native.ledger.snapshot();
      assert.equal(state.invocations.length,129);
      assert.equal(native.supervisor.registry.all().length,129);
      assert.equal(state.invocations.at(-1)?.childSessionId,'ses_child');
      assert.ok(state.historyHead);
      const restored=await NativeLedger.load(f.directory,integration,key);
      const later=new NativeSupervision(restored,f.nativeApi,new Supervisor(f.legacyApi,f.clock));
      try{
        await later.enable(f.port);
        const old=historical(0);
        f.nativeApi.rows.set('ses_parent',[{id:old.rootId,type:'user'},{id:old.assistantId,type:'assistant'},
          {id:'msg_late',type:'synthetic',metadata:{source:'subagent',childID:old.childSessionId,state:'completed'}},
          {id:'msg_follow',type:'assistant'}]);
        await assert.rejects(later.wrap(async()=>{count++;return {content:'duplicate'};})(input,
          {...f.ctx,messageID:old.assistantId,id:old.callId}),/already attempted/);
        assert.equal(count,1);
        assert.equal((await later.prepare(input,{...f.ctx,messageID:'msg_follow',id:'call_follow'})).rootId,old.rootId);
      }finally{later.dispose();}
      await writeFile(join(restored.directory,'history-'+state.historyHead+'.json'),'{}');
      await assert.rejects(NativeLedger.load(f.directory,integration,key),/history integrity/);
    }finally{native.dispose();}
  }finally{await f.close();}
});

test('retirement keeps live families, unknown submissions, unverified stops and unresolved alerts',async()=>{
  const f=await fixture();try{
    const rows=Array.from({length:256},(_,i)=>historical(i));
    const alert=(i:number)=>({receipt:{schemaVersion:1 as const,integrationId:integration,parentSessionId:'ses_parent',
      rootId:'msg_root_'+i,assistantId:'msg_assistant_'+i,callId:'call_'+i,childSessionId:'ses_child_'+i,
      taskId:'task_'+i,attemptId:'attempt_'+i,alertId:'alert_'+i,messageId:'msg_alert_'+i},
      state:'handled' as const,health:'suspected_stall',resolved:i===6});
    await f.ledger.update(s=>{
      s.invocations.push(...rows);
      s.invocations[0]!.settled=false;
      Object.assign(s.invocations[1]!,{settled:false,joinedTo:'task_0',childSessionId:'ses_child_0'});
      s.invocations[2]!.commands=[{callId:'cmd',stopped:false}];
      s.invocations[3]!.submission='unknown';
      Object.assign(s.invocations[5]!,{settled:false,joinedTo:'task_4',childSessionId:'ses_child_4'});
      s.alerts.push(alert(6),alert(7));
    });
    await f.ledger.update(s=>s.invocations.push(historical(256)));
    await f.ledger.update(s=>s.invocations.push(...Array.from({length:180},(_,i)=>historical(i+257))));
    const restored=await NativeLedger.load(f.directory,integration,key);
    const state=restored.snapshot(),ids=new Set(state.invocations.map(t=>t.taskId));
    for(const i of [0,1,2,3,7])assert.ok(ids.has('task_'+i));
    for(const i of [4,5,6])assert.ok(!ids.has('task_'+i));
    assert.deepEqual(state.alerts.map(a=>a.receipt.alertId),['alert_7']);
    assert.equal(restored.alertRoot('ses_parent','msg_alert_6'),'msg_root_6');
    assert.equal(restored.alertRoot('ses_other','msg_alert_6'),undefined);
    assert.equal(restored.reportOwners('ses_parent','ses_child_4').length,1);
    assert.equal(restored.reportOwners('ses_parent','ses_child_175')[0]?.rootId,'msg_root_175');
    assert.equal(restored.reportOwners('ses_other','ses_child_4').length,0);
  }finally{await f.close();}
});

test('more than 256 live tasks remain intact and can settle',async()=>{
  const f=await fixture();try{
    await f.ledger.update(s=>s.invocations.push(...Array.from({length:260},(_,i)=>({...historical(i),settled:false}))));
    const ledger=await NativeLedger.load(f.directory,integration,key);
    assert.equal(ledger.snapshot().invocations.length,260);
    await ledger.update(s=>{for(const t of s.invocations)t.settled=true;});
    assert.equal(ledger.snapshot().invocations.length,128);
  }finally{await f.close();}
});

test('native asynchronous dispatch forwards process guidance without mutating the caller input or duplicating dispatch',async()=>{
  const f=await fixture();try{
    let calls=0;
    const execute=f.native.wrap(async(value,ctx)=>{
      calls++;assert.equal((value as typeof input).prompt,input.prompt+'\nUse supervisor_run.');
      await ctx.progress({sessionID:'ses_child',status:'running'});
      return {content:'Native result',metadata:{sessionID:'ses_child'}};
    },'\nUse supervisor_run.');
    assert.equal(f.native.wrap(execute,'duplicate'),execute);
    await execute(input,f.ctx);
    assert.equal(input.prompt,'Authorized fixture');assert.equal(calls,1);
    assert.equal(f.supervisor.registry.all()[0]!.native!.rootId,'msg_A');
  }finally{await f.close();}
});

test('a completion after sequential child reuse retains its original root through a newer user prompt and reload',async()=>{
  const f=await fixture();try{
    const a=await f.native.prepare(input,f.ctx);await f.native.bind(a,'ses_child',f.ctx.signal);await f.native.finish(a.taskId,true);
    const aCall={id:a.assistantId,type:'assistant',content:[{type:'tool',id:a.callId,name:'subagent',state:{metadata:{sessionID:'ses_child'}}}]};
    const b={...f.ledger.snapshot().invocations[0]!,taskId:'task_B',attemptId:'attempt_B',rootId:'msg_B',assistantId:'msg_callB',callId:'call_B',settled:true};
    await f.ledger.update(s=>{s.invocations[0]!.settled=true;s.invocations.push(b);});
    f.nativeApi.rows.set('ses_parent',[{id:'msg_A',type:'user'},aCall,
      {id:'msg_reportA',type:'synthetic',metadata:{source:'subagent',childID:'ses_child',state:'completed'}},
      {id:'msg_B',type:'user'},{id:b.assistantId,type:'assistant',content:[{type:'tool',id:b.callId,name:'subagent',state:{metadata:{sessionID:'ses_child'}}}]},
      {id:'msg_C',type:'user'},{id:'msg_reportB',type:'synthetic',metadata:{source:'subagent',childID:'ses_child',state:'completed'}},{id:'msg_next',type:'assistant'}]);
    const reloaded=new NativeSupervision(await NativeLedger.load(f.directory,integration,key),f.nativeApi,new Supervisor(f.legacyApi,f.clock));
    try{await reloaded.enable(f.port);const task=await reloaded.prepare(input,{...f.ctx,messageID:'msg_next',id:'call_next'});assert.equal(task.rootId,'msg_B');}
    finally{reloaded.dispose();}
  }finally{await f.close();}
});
test('native tool remains the only dispatcher; child ownership is durable before prompt/managed execution, duplicate identity cannot create another task',async()=>{
  const f=await fixture();try{
    let calls=0;
    const execute=f.native.wrap(async(_input,ctx)=>{calls++;await ctx.progress({sessionID:'ses_child',status:'running'});
      await f.native.claimCommand('ses_child','child_call',ctx.signal);
      const persisted=await NativeLedger.load(f.directory,integration,key);
      assert.equal(persisted.snapshot().invocations[0]!.childSessionId,'ses_child');
      return {content:'Native result',metadata:{sessionID:'ses_child'}};
    });
    assert.equal((await execute(input,f.ctx)).content,'Native result');assert.equal(calls,1);
    assert.equal(f.legacyApi.creates,0);assert.equal(f.legacyApi.dispatches,0);
    const first=await f.native.prepare(input,f.ctx),again=await f.native.prepare(input,f.ctx);
    assert.equal(first.taskId,again.taskId);assert.equal(f.ledger.snapshot().invocations.length,1);
    await assert.rejects(f.native.claimCommand('ses_child','child_call',f.ctx.signal),/already attempted/);
  }finally{await f.close();}
});
test('A exception queues during B/C; reload and duplicate ticks do not resubmit, delivery is separate from handling',async()=>{
  const f=await fixture();try{
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
    f.nativeApi.rows.get('ses_parent')!.push({id:'msg_B',type:'user'},{id:'msg_replyB',type:'assistant'},{id:'msg_C',type:'user'});
    await f.supervisor.observe(t.taskId,'ses_parent');f.clock.time=400000;await f.native.tick();assert.equal(f.sent.length,1);
    const notice=f.ledger.snapshot().alerts[0]!;assert.equal(notice.receipt.rootId,'msg_A');assert.equal(notice.state,'submitted');assert.equal(f.sent[0]!.delivery,'queue');
    await f.native.tick();assert.equal(f.sent.length,1);
    await f.native.event({type:'session.inbox.delivered',data:{sessionID:'ses_parent',inboxID:notice.receipt.messageId}});
    assert.equal(f.ledger.snapshot().alerts[0]!.state,'observed');
    await assert.rejects(f.native.acknowledge('ses_parent',notice.receipt.alertId,'msg_replyB'),/another input/);
    f.nativeApi.rows.get('ses_parent')!.push({id:notice.receipt.messageId,type:'synthetic',metadata:{source:'supervisor'}},{id:'msg_alertReply',type:'assistant'});
    await assert.rejects(f.native.acknowledge('ses_parent',notice.receipt.alertId,'msg_alertReply'),/Read current/);
    await f.native.status('ses_parent',t.taskId,'msg_alertReply');
    await f.native.acknowledge('ses_parent',notice.receipt.alertId,'msg_alertReply');assert.equal(f.ledger.snapshot().alerts[0]!.state,'handled');
    const reloaded=new NativeSupervision(await NativeLedger.load(f.directory,integration,key),f.nativeApi,new Supervisor(f.legacyApi,f.clock));
    await reloaded.enable(f.port);await reloaded.tick();assert.equal(f.sent.length,1);reloaded.dispose();
  }finally{await f.close();}
});

test('a stalled GUI task queues the original A routing block during B/C and rejects a swapped delivery root',async()=>{
  const f=await fixture();try{
    f.nativeApi.rows.get('ses_parent')![0]!.metadata={ocUiTask:{version:1,sessionId:'ses_parent',taskId:'msg_A'}};
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
    f.nativeApi.rows.get('ses_parent')!.push({id:'msg_B',type:'user'},{id:'msg_C',type:'user'});
    await f.supervisor.observe(t.taskId,'ses_parent');f.clock.time=400000;await f.native.tick();
    const sent=f.sent[0]!,text=String(sent.text),meta=sent.metadata as Record<string,unknown>;
    assert.equal(sent.delivery,'queue');assert.equal(sent.resume,true);
    assert.match(text,/<oc-ui-internal>/);assert.match(text,/<!-- oc-ui:reply-to=msg_A -->/);
    assert.match(text,/supervisor_native_status/);assert.match(text,/same original task ID/);
    assert.match(text,/oc-ui:files=/);assert.doesNotMatch(text,/reply-to=msg_[BC]/);
    assert.deepEqual(meta.ocUiTask,{version:1,sessionId:'ses_parent',taskId:'msg_A'});
    assert.equal(meta.taskId,t.taskId);assert.equal(meta.attemptId,t.attemptId);
    const alert=f.ledger.snapshot().alerts[0]!;
    const delivery=f.nativeApi.deliveries.get(alert.receipt.messageId)!;
    ((delivery.record.payload as {metadata:Record<string,unknown>}).metadata).rootId='msg_C';
    await assert.rejects(f.native.tick(),/identity mismatch/);assert.equal(f.sent.length,1);
  }finally{await f.close();}
});

test('recovery during GUI context lookup cancels the pending alert before submission',async()=>{
  const f=await fixture();try{
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
    f.nativeApi.hasGuiTask=async()=>{f.supervisor.registry.get(t.taskId,'ses_parent').health='running';return true;};
    await f.supervisor.observe(t.taskId,'ses_parent');f.clock.time=400000;await f.native.tick();
    assert.equal(f.sent.length,0);assert.equal(f.ledger.snapshot().alerts[0]!.state,'dropped');
  }finally{await f.close();}
});

test('unavailable GUI context still notifies through signed ownership without inventing GUI metadata',async()=>{
  const f=await fixture();try{
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
    f.nativeApi.hasGuiTask=async()=>{throw Error('offline');};
    await f.supervisor.observe(t.taskId,'ses_parent');f.clock.time=400000;await f.native.tick();
    assert.equal(f.sent.length,1);assert.doesNotMatch(String(f.sent[0]!.text),/<oc-ui-internal>/);
    assert.equal((f.sent[0]!.metadata as Record<string,unknown>).rootId,'msg_A');
  }finally{await f.close();}
});

test('concurrent stall observations cannot create duplicate notification episodes',async()=>{
  const f=await fixture();try{
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
    await f.supervisor.observe(t.taskId,'ses_parent');f.clock.time=400000;await f.supervisor.observe(t.taskId,'ses_parent');
    await Promise.all([f.native.tick(),f.native.tick()]);
    assert.equal(f.sent.length,1);assert.equal(f.ledger.snapshot().alerts.length,1);
  }finally{await f.close();}
});

test('recovery while persisting the signed receipt prevents a stale model wake-up',async()=>{
  const f=await fixture();try{
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
    const write=f.ledger.receipt.bind(f.ledger);f.ledger.receipt=async r=>{await write(r);f.supervisor.registry.get(t.taskId,'ses_parent').health='running';};
    await f.supervisor.observe(t.taskId,'ses_parent');f.clock.time=400000;await f.native.tick();
    assert.equal(f.sent.length,0);assert.equal(f.ledger.snapshot().alerts[0]!.state,'dropped');
  }finally{await f.close();}
});
test('ambiguous queued submission is durable and never automatically retried',async()=>{
  const f=await fixture();try{
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
    let attempts=0;await f.native.enable({synthetic:async()=>{attempts++;throw Error('lost response');},inbox:f.port.inbox});
    await f.supervisor.observe(t.taskId,'ses_parent');f.clock.time=400000;await f.native.tick();assert.equal(f.ledger.snapshot().alerts[0]!.state,'unknown');await f.native.tick();assert.equal(attempts,1);
    const reloaded=new NativeSupervision(await NativeLedger.load(f.directory,integration,key),f.nativeApi,new Supervisor(f.legacyApi,f.clock));
    await reloaded.enable({synthetic:async()=>{attempts++;throw Error('must not retry');},inbox:f.port.inbox});await reloaded.tick();assert.equal(attempts,1);reloaded.dispose();
  }finally{await f.close();}
});
test('completed child report cannot finish a running descendant; native completion does not enqueue a second completion message',async()=>{
  const f=await fixture();try{
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
    f.legacyApi.snapshots.set('ses_child',snapshot('ses_child',{status:'idle',terminal:'completed',messageIds:['msg_childInput','msg_done'],result:{messageId:'msg_result',text:'Ready',outcome:'completed'}}));
    f.nativeApi.jobRows=[{id:'job_nested',kind:'subagent',sessionID:'ses_child',childSessionID:'ses_nested',status:'running',started:1}];
    await f.supervisor.observe(t.taskId,'ses_parent');assert.equal(f.supervisor.status(t.taskId,'ses_parent').phase,'active');
    f.nativeApi.jobRows=[];await f.supervisor.observe(t.taskId,'ses_parent');assert.equal(f.supervisor.status(t.taskId,'ses_parent').phase,'terminal');await f.native.tick();assert.equal(f.sent.length,0);
  }finally{await f.close();}
});
test('same running child followup preserves A; subsequent idle reuse receives a distinct attempt without moving A',async()=>{
  const f=await fixture();try{
    const a=await f.native.prepare(input,f.ctx);await f.native.bind(a,'ses_child',f.ctx.signal);await f.native.finish(a.taskId,true);
    f.nativeApi.jobRows=[{id:'ses_child',kind:'subagent',sessionID:'ses_parent',childSessionID:'ses_child',status:'running',started:1}];
    f.nativeApi.rows.get('ses_parent')!.push({id:'msg_B',type:'user'},{id:'msg_assistantB',type:'assistant'});
    const b=await f.native.prepare(input,{...f.ctx,messageID:'msg_assistantB',id:'call_B'});await f.native.bind(b,'ses_child',f.ctx.signal);await f.native.finish(b.taskId,true);
    assert.equal(f.ledger.snapshot().invocations[1]!.joinedTo,a.taskId);assert.equal(f.supervisor.registry.all().length,1);
    f.nativeApi.jobRows=[];f.legacyApi.snapshots.set('ses_child',snapshot('ses_child',{status:'idle',terminal:'completed',messageIds:['msg_end']}));await f.native.tick();
    f.nativeApi.rows.get('ses_parent')!.push({id:'msg_C',type:'user'},{id:'msg_assistantC',type:'assistant'});
    const c=await f.native.prepare(input,{...f.ctx,messageID:'msg_assistantC',id:'call_C'});await f.native.bind(c,'ses_child',f.ctx.signal);
    assert.notEqual(c.attemptId,a.attemptId);assert.equal(f.supervisor.registry.all().length,2);assert.equal(f.supervisor.registry.get(a.taskId,'ses_parent').native!.rootId,'msg_A');
  }finally{await f.close();}
});
test('unknown process claim survives reload and prevents false closeout and overlapping replacement',async()=>{
  const f=await fixture();try{
    const a=await f.native.prepare(input,f.ctx);await f.native.bind(a,'ses_child',f.ctx.signal);await f.native.finish(a.taskId,true);await f.native.claimCommand('ses_child','call_process',f.ctx.signal);
    f.legacyApi.snapshots.set('ses_child',snapshot('ses_child',{status:'idle',terminal:'completed',messageIds:['msg_done']}));
    const reloaded=new NativeSupervision(await NativeLedger.load(f.directory,integration,key),f.nativeApi,new Supervisor(f.legacyApi,f.clock));await reloaded.enable(f.port);await reloaded.tick();
    const result=await reloaded.status('ses_parent',a.taskId);assert.equal(result[0]!.phase,'active');assert.equal(result[0]!.health,'suspected_stall');assert.equal(result[0]!.safeToRetry,false);reloaded.dispose();
  }finally{await f.close();}
});
test('signed ledger and receipt reject tampering and cross-integration reuse',async()=>{
  const f=await fixture();try{
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);await f.supervisor.observe(t.taskId,'ses_parent');f.clock.time=400000;await f.native.tick();
    await assert.rejects(NativeLedger.load(f.directory,'c'.repeat(64),key),/identity/);
    const path=join(f.ledger.directory,'ledger.json'),raw=JSON.parse(await readFile(path,'utf8'));raw.payload.invocations[0].rootId='msg_C';await writeFile(path,JSON.stringify(raw));
    await assert.rejects(NativeLedger.load(f.directory,integration,key),/Invalid native/);
  }finally{await f.close();}
});

test('duplicate concurrent native calls share one dispatch and an accepted invocation never dispatches again',async()=>{
  const f=await fixture();try{let calls=0;const execute=f.native.wrap(async(_i,c)=>{calls++;await c.progress({sessionID:'ses_child'});return {content:'Started',metadata:{sessionID:'ses_child'}};});
    const [a,b]=await Promise.all([execute(input,f.ctx),execute(input,f.ctx)]);assert.deepEqual(a,b);assert.equal(calls,1);
    await assert.rejects(execute(input,f.ctx),/already attempted/);assert.equal(calls,1);
  }finally{await f.close();}
});
test('native cancellation survives reload, fences new commands, and never becomes safe-to-retry without stop evidence',async()=>{
  const f=await fixture();try{
    const a=await f.native.prepare(input,f.ctx);await f.native.bind(a,'ses_child',f.ctx.signal);await f.native.finish(a.taskId,true);
    const result=await f.native.cancel('ses_parent',a.taskId);assert.equal(result.safeToRetry,false);
    const restored=new Supervisor(f.legacyApi,f.clock),native=new NativeSupervision(await NativeLedger.load(f.directory,integration,key),f.nativeApi,restored);await native.enable(f.port);
    assert.equal(restored.status(a.taskId,'ses_parent').cancellation,'acknowledged');assert.equal(restored.status(a.taskId,'ses_parent').health,'cancel_unknown');
    assert.equal((await native.status('ses_child',a.taskId))[0]!.safeToRetry,false);native.dispose();
    await assert.rejects(f.native.status('ses_foreign',a.taskId),/not owned/);
  }finally{await f.close();}
});
test('an exception is deduplicated until recovery, but a later distinct failure episode can notify again',async()=>{
  const f=await fixture();try{
    const a=await f.native.prepare(input,f.ctx);await f.native.bind(a,'ses_child',f.ctx.signal);await f.native.finish(a.taskId,true);await f.supervisor.observe(a.taskId,'ses_parent');
    f.clock.time=400000;await f.native.tick();assert.equal(f.sent.length,1);
    f.legacyApi.snapshots.set('ses_child',snapshot('ses_child',{activity:['fresh'],messageIds:['msg_new']}));await f.supervisor.observe(a.taskId,'ses_parent');await f.native.tick();
    assert.equal(f.ledger.snapshot().alerts[0]!.resolved,true);assert.equal(f.cancelled.length,1);
    f.clock.time=800000;await f.supervisor.observe(a.taskId,'ses_parent');await f.native.tick();assert.equal(f.sent.length,2);
  }finally{await f.close();}
});

test('native Goal start/resume invocations retain the immutable Goal root rather than the latest user prompt',async()=>{
  const f=await fixture();try{
    f.nativeApi.rows.set('ses_parent',[{id:'msg_goalRoot',type:'synthetic',description:'Goal objective',metadata:{source:'goal',goalID:'goal_A'}},
      {id:'msg_B',type:'user'},{id:'msg_resume',type:'synthetic',metadata:{source:'goal',goalID:'goal_A'}},{id:f.ctx.messageID,type:'assistant'}]);
    const task=await f.native.prepare(input,f.ctx);assert.equal(task.rootId,'msg_goalRoot');
  }finally{await f.close();}
});


async function stalledRecovery(f:Awaited<ReturnType<typeof fixture>>){
  const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
  await f.supervisor.observe(t.taskId,'ses_parent');f.clock.time=400000;await f.native.tick();return t;
}
async function consumeRecovery(f:Awaited<ReturnType<typeof fixture>>,index:number,taskId:string,plan?:Parameters<NativeSupervision['acknowledge']>[3]){
  const a=f.ledger.snapshot().alerts[index]!;
  f.nativeApi.rows.get('ses_parent')!.push({id:a.receipt.messageId,type:'synthetic',metadata:{source:'supervisor'}},{id:'msg_inspect_'+index,type:'assistant'});
  await f.native.event({type:'session.inbox.delivered',data:{sessionID:'ses_parent',inboxID:a.receipt.messageId}});
  await f.native.status('ses_parent',taskId,'msg_inspect_'+index);
  return f.native.acknowledge('ses_parent',a.receipt.alertId,'msg_inspect_'+index,plan);
}

test('acknowledgement stays unresolved; bounded recovery reminders preserve A across B/C and cannot busy-loop',async()=>{
 let now=1800000000000;const f=await fixture(()=>now);try{
  const task=await stalledRecovery(f);
  f.nativeApi.rows.get('ses_parent')!.push({id:'msg_B',type:'user'},{id:'msg_C',type:'user'});
  const ack=await consumeRecovery(f,0,task.taskId);assert.equal(ack.resolved,false);
  const first=f.ledger.snapshot().alerts[0]!,deadline=first.handledAt;
  now+=30000;await f.native.acknowledge('ses_parent',first.receipt.alertId,'msg_inspect_0');assert.equal(f.ledger.snapshot().alerts[0]!.handledAt,deadline);
  await f.native.tick();assert.equal(f.sent.length,1);
  now+=30001;await Promise.all([f.native.tick(),f.native.tick()]);assert.equal(f.sent.length,2);
  assert.match(String(f.sent[1]!.text),/Recovery follow-up 1\/2/);assert.match(String(f.sent[1]!.text),/supervisor_cancel/);
  await consumeRecovery(f,1,task.taskId);now+=60001;await f.native.tick();assert.equal(f.sent.length,3);
  await consumeRecovery(f,2,task.taskId);now+=600000;await f.native.tick();assert.equal(f.sent.length,3);
  const status=(await f.native.status('ses_parent',task.taskId))[0]!;
  assert.equal(status.recovery?.state,'needs_attention');assert.equal(status.recovery?.restartAllowed,false);
  for(const a of f.ledger.snapshot().alerts){assert.notEqual(a.resolved,true);assert.equal(a.receipt.rootId,'msg_A');assert.equal(a.receipt.attemptId,task.attemptId);}
  assert.equal(f.ledger.snapshot().alerts[1]!.recoveryOf,first.receipt.alertId);
 }finally{await f.close();}
});

test('a recovery deadline survives reload without duplicate notification or ownership migration',async()=>{
 let now=1800000000000;const f=await fixture(()=>now);try{
  const t=await stalledRecovery(f);await consumeRecovery(f,0,t.taskId);
  await f.ledger.update(s=>{s.invocations[0]!.progressWall=Date.now()-400000;});
  now+=60001;
  const reloaded=new NativeSupervision(await NativeLedger.load(f.directory,integration,key),f.nativeApi,new Supervisor(f.legacyApi,f.clock),()=>now);
  try{await reloaded.enable(f.port);await reloaded.tick();await reloaded.tick();assert.equal(f.sent.length,2);assert.equal((f.sent[1]!.metadata as Record<string,unknown>).rootId,'msg_A');}
  finally{reloaded.dispose();}
 }finally{await f.close();}
});

test('fresh progress resolves the episode and cancels a queued recovery reminder',async()=>{
 let now=1800000000000;const f=await fixture(()=>now);try{
  const t=await stalledRecovery(f);await consumeRecovery(f,0,t.taskId);now+=60001;await f.native.tick();assert.equal(f.sent.length,2);
  const reminder=f.ledger.snapshot().alerts[1]!;
  f.legacyApi.snapshots.set('ses_child',snapshot('ses_child',{activity:['real new output'],messageIds:['msg_progress']}));
  await f.supervisor.observe(t.taskId,'ses_parent');await f.native.tick();
  assert.ok(f.cancelled.includes(reminder.receipt.messageId));assert.ok(f.ledger.snapshot().alerts.every(a=>a.resolved));
  now+=600000;await f.native.tick();assert.equal(f.sent.length,2);
 }finally{await f.close();}
});

test('recovery inspection exposes queued followups and preparing tools without leaking their payloads',async()=>{
 const f=await fixture();try{
  const t=await stalledRecovery(f);
  f.nativeApi.rows.set('ses_child',[{id:'msg_childTool',type:'assistant',finish:undefined,content:[{type:'tool',name:'shell',state:{status:'streaming',input:'private command'},time:{created:1}}]}]);
  f.nativeApi.inputRows.set('ses_child',[{id:'msg_queued',delivery:'steer',createdAt:1}]);
  const result=(await f.native.status('ses_parent',t.taskId))[0]!;
  assert.equal(result.diagnostics?.available,true);assert.match(JSON.stringify(result.diagnostics),/still queued/);
  assert.doesNotMatch(JSON.stringify(result.diagnostics),/private command/);assert.equal(result.recovery?.restartAllowed,false);
 }finally{await f.close();}
});

test('cancellation uncertainty remains monitored; confirmed stop permits a fresh child under the same original root',async()=>{
 let now=1800000000000;const f=await fixture(()=>now);try{
  const t=await stalledRecovery(f);await consumeRecovery(f,0,t.taskId);
  const cancelled=await f.native.cancel('ses_parent',t.taskId);assert.equal(cancelled.safeToRetry,false);
  await f.native.tick();assert.equal(f.sent.length,2);assert.equal(f.ledger.snapshot().alerts[1]!.health,'cancel_unknown');
  f.legacyApi.snapshots.set('ses_child',snapshot('ses_child',{status:'idle',terminal:'failed',executionStopConfirmed:true,untrackedExecutionPossible:false,messageIds:['msg_stopped']}));
  await f.supervisor.observe(t.taskId,'ses_parent');await f.native.tick();
  const state=(await f.native.status('ses_parent',t.taskId))[0]!;assert.equal(state.safeToRetry,true);assert.equal(state.recovery?.restartAllowed,true);
  const a=f.ledger.snapshot().alerts[1]!;f.nativeApi.rows.get('ses_parent')!.push({id:a.receipt.messageId,type:'synthetic',metadata:{source:'supervisor'}},{id:'msg_replacement',type:'assistant'});
  const replacement=await f.native.prepare(input,{...f.ctx,messageID:'msg_replacement',id:'call_replacement'});await f.native.bind(replacement,'ses_newChild',f.ctx.signal);
  assert.equal(replacement.rootId,t.rootId);assert.notEqual(replacement.attemptId,t.attemptId);assert.equal(f.ledger.snapshot().invocations.find(row=>row.taskId===replacement.taskId)!.childSessionId,'ses_newChild');
 }finally{await f.close();}
});


test('recovery acknowledgements require a concrete plan and cannot claim unrequested cancellation or repeat observation',async()=>{
 let now=1800000000000;const f=await fixture(()=>now);try{
  const t=await stalledRecovery(f);
  await assert.rejects(consumeRecovery(f,0,t.taskId,{action:'cancel_requested',reason:'Not actually cancelled'}),/Call supervisor_cancel/);
  const initial=f.ledger.snapshot().alerts[0]!;
  await f.native.acknowledge('ses_parent',initial.receipt.alertId,'msg_inspect_0',{action:'observe',reason:'One bounded inspection window'});
  assert.equal(f.ledger.snapshot().alerts[0]!.recoveryAction,'observe');
  now+=60001;await f.native.tick();
  await assert.rejects(consumeRecovery(f,1,t.taskId,{action:'observe',reason:'Blindly wait again'}),/Persistent stall/);
  const reminder=f.ledger.snapshot().alerts[1]!;
  await f.native.acknowledge('ses_parent',reminder.receipt.alertId,'msg_inspect_1',{action:'blocked',reason:'Stop coverage is not yet verified; inspect the original command tree'});
  const saved=await NativeLedger.load(f.directory,integration,key);
  assert.equal(saved.snapshot().alerts[1]!.recoveryAction,'blocked');assert.match(saved.snapshot().alerts[1]!.recoveryReason!,/Stop coverage/);
 }finally{await f.close();}
});


test('cancellation rechecks stop after removing owned queued followups',async()=>{
 const f=await fixture();try{
  const t=await stalledRecovery(f);await consumeRecovery(f,0,t.taskId);
  let cleared=false;
  f.nativeApi.cancelTaskInputs=async child=>{
   assert.equal(child,'ses_child');cleared=true;
   f.legacyApi.snapshots.set(child,snapshot(child,{status:'idle',terminal:'failed',executionStopConfirmed:true,untrackedExecutionPossible:false,messageIds:['msg_cancelled']}));
   return {cancelledIds:['msg_ownFollowup'],retainedIds:[]};
  };
  const result=await f.native.cancel('ses_parent',t.taskId);
  assert.equal(cleared,true);assert.equal(result.safeToRetry,true);assert.deepEqual(result.queuedInputs,{cancelledIds:['msg_ownFollowup'],retainedIds:[]});
 }finally{await f.close();}
});

test('GUI append and status review dispatch retain the registered original task across pages',async()=>{
  const f=await fixture();try{
    const metadata={ocUiTask:{version:1,sessionId:'ses_parent',taskId:'msg_original'}};
    for(const id of ['msg_append','msg_ui_review_'+'a'.repeat(32)]){
      f.nativeApi.rows.set('ses_parent',[{id:'msg_original',type:'user',metadata},
        ...Array.from({length:7},(_,i)=>({id:'msg_other'+i,type:'user'})),
        {id,type:'user',metadata},{id:f.ctx.messageID,type:'assistant'}]);
      const t=await f.native.prepare(input,{...f.ctx,id:'call_'+id});
      assert.equal(t.rootId,'msg_original');
    }
  }finally{await f.close();}
});
test('unregistered or foreign GUI metadata cannot redirect a native dispatch',async()=>{
  const f=await fixture();try{
    for(const sessionId of ['ses_parent','ses_foreign']){
      const metadata={ocUiTask:{version:1,sessionId,taskId:'msg_unregistered'}};
      f.nativeApi.rows.set('ses_parent',[{id:'msg_unregistered',type:'user'},
        {id:'msg_current',type:'user',metadata},{id:f.ctx.messageID,type:'assistant'}]);
      const t=await f.native.prepare(input,{...f.ctx,id:'call_'+sessionId});
      assert.equal(t.rootId,'msg_current');
    }
  }finally{await f.close();}
});

test('concurrent first bindings never persist two owners for the same child',async()=>{
  const f=await fixture();try{
    const a=await f.native.prepare(input,f.ctx);
    const b=await f.native.prepare(input,{...f.ctx,id:'second_call'});
    let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
    const page=f.nativeApi.messagePage.bind(f.nativeApi);let readers=0;
    f.nativeApi.messagePage=async(...args)=>{
      if(args[0]==='ses_child'){if(++readers===2)release();await gate;}
      return page(...args);
    };
    const attempts=await Promise.allSettled([a,b].map(row=>f.native.bind(row,'ses_child',f.ctx.signal)));
    assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
    const persisted=await NativeLedger.load(f.directory,integration,key);
    assert.equal(persisted.snapshot().invocations.filter(i=>i.childSessionId==='ses_child'&&!i.joinedTo).length,1);
    assert.equal(f.supervisor.registry.all().length,1);
  }finally{await f.close();}
});
test('a reused child with no observed messages cannot complete from an old baseline',async()=>{
  const f=await fixture();try{
    f.nativeApi.rows.set('ses_child',[{type:'idle',id:'msg_old'}]);
    const a=await f.native.prepare(input,f.ctx);await f.native.bind(a,'ses_child',f.ctx.signal);await f.native.finish(a.taskId,true);
    f.legacyApi.snapshots.set('ses_child',snapshot('ses_child',{status:'idle',terminal:'completed',messageIds:[]}));
    await f.supervisor.observe(a.taskId,'ses_parent');
    assert.equal(f.supervisor.registry.get(a.taskId,'ses_parent').phase,'active');
  }finally{await f.close();}
});

function interruptedChild() {
  const messages = ['completed','completed','error'].map((status,i)=>({
    id:'msg_shell'+i,type:'assistant',time:{created:i+1},content:[{
      type:'tool',name:'shell',id:'call_'+i,state:{status,input:{},...(i===2
        ? {error:{type:'aborted',message:'The user declined this tool call'}}
        : {metadata:{status:'completed',exit:i}})}
    }]
  }));
  return snapshotFromV2('ses_child',messages,{},[],[]);
}

test('an idle aborted shell without an idle record permits a parent-directed continuation',async()=>{
  const f=await fixture();try {
    const old=await stalledRecovery(f);
    f.legacyApi.snapshots.set('ses_child',interruptedChild());
    f.nativeApi.rows.get('ses_parent')!.push({id:'msg_redirect',type:'assistant'});
    const next=await f.native.prepare(input,{...f.ctx,messageID:'msg_redirect',id:'call_redirect'});
    await f.native.bind(next,'ses_child',f.ctx.signal);
    const prior=f.ledger.snapshot().invocations.find(t=>t.taskId===old.taskId)!;
    assert.equal(prior.settled,true);assert.equal(prior.outcome,'failed');
    assert.equal(f.supervisor.status(old.taskId,'ses_parent').safeToRetry,false);
    assert.equal(f.supervisor.status(next.taskId,'ses_parent').phase,'active');
  }finally{await f.close();}
});

test('interrupted shell closes on cancel without claiming process termination or bypassing live work',async()=>{
  const f=await fixture();try {
    const t=await stalledRecovery(f),child=interruptedChild();
    f.legacyApi.snapshots.set('ses_child',{...child,process:'active'});
    await f.native.cancel('ses_parent',t.taskId);
    for(const changes of [{process:'active' as const},{status:'busy' as const},{pendingTools:1},
      {permissionIds:['req_1']},{questionIds:['form_1']},{messageIds:['msg_later']},{processReviewNeeded:true}]){
      f.legacyApi.snapshots.set('ses_child',{...child,...changes});
      await f.supervisor.observe(t.taskId,'ses_parent');
      assert.equal(f.supervisor.status(t.taskId,'ses_parent').phase,'active');
    }
    f.legacyApi.snapshots.set('ses_child',child);
    await f.supervisor.observe(t.taskId,'ses_parent');await f.native.tick();
    const state=(await f.native.status('ses_parent',t.taskId))[0]!;
    assert.match(state.recovery!.next,/Continue authorized work/);
    assert.equal(state.phase,'terminal');assert.equal(state.outcome,'failed');
    assert.equal(state.safeToRetry,false);assert.equal(state.result,null);
    assert.equal(f.ledger.snapshot().invocations.find(x=>x.taskId===t.taskId)?.settled,true);
  }finally{await f.close();}
});

test('idle shell denial alerts the original GUI prompt on first observation and retracts after recovery',async()=>{
  const f=await fixture();try {
    const parent=f.nativeApi.rows.get('ses_parent')!;
    parent[0]!.metadata={ocUiTask:{version:1,sessionId:'ses_parent',taskId:'msg_A'}};
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
    parent.push({type:'user',id:'msg_B'},{type:'assistant',id:'msg_answerB'});
    f.legacyApi.snapshots.set('ses_child',interruptedChild());
    await f.native.tick();await f.native.tick();
    assert.equal(f.sent.length,1);
    const notice=f.sent[0]!;
    assert.equal(notice.sessionID,'ses_parent');assert.equal(notice.resume,true);
    assert.match(String(notice.text),/User declined the shell call/);
    assert.match(String(notice.text),/oc-ui:reply-to=msg_A/);assert.doesNotMatch(String(notice.text),/msg_B/);
    assert.equal((notice.metadata as any).taskId,t.taskId);
    const saved=await NativeLedger.load(f.directory,integration,key);
    assert.equal(saved.snapshot().alerts[0]!.interruptionId,'msg_shell2');
    f.legacyApi.snapshots.set('ses_child',snapshot('ses_child',{messageIds:['msg_resumed']}));
    await f.supervisor.observe(t.taskId,'ses_parent');await f.native.tick();
    assert.deepEqual(f.cancelled,[notice.id]);assert.ok(f.ledger.snapshot().alerts[0]!.resolved);
  }finally{await f.close();}
});

test('active work, pending requests and stale shell errors do not trigger early recovery',async()=>{
  const f=await fixture();try {
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
    for(const change of [{process:'active' as const},{status:'busy' as const},{pendingTools:1},
      {permissionIds:['req_1']},{questionIds:['form_1']},{messageIds:['msg_later']}]){
      f.legacyApi.snapshots.set('ses_child',{...interruptedChild(),...change});
      await f.supervisor.observe(t.taskId,'ses_parent');await f.native.tick();
      assert.equal(f.sent.length,0);
    }
  }finally{await f.close();}
});

test('a new assistant error supersedes a queued stall without forwarding raw error data',async()=>{
  const f=await fixture();try {
    const t=await stalledRecovery(f);
    const failed=snapshotFromV2('ses_child',[{id:'msg_failure',type:'assistant',time:{created:2},
      finish:'error',content:[],error:{message:'private file path'}}],{},[],[]);
    f.legacyApi.snapshots.set('ses_child',failed);
    await f.supervisor.observe(t.taskId,'ses_parent');await f.native.tick();await f.native.tick();
    assert.equal(f.sent.length,2);assert.deepEqual(f.cancelled,[f.sent[0]!.id]);
    assert.match(String(f.sent[1]!.text),/child assistant ended with an error/);
    assert.doesNotMatch(String(f.sent[1]!.text),/private file path/);
    assert.equal(f.supervisor.status(t.taskId,'ses_parent').interruptedShell,false);
  }finally{await f.close();}
});

test('persistent services allow a normal answer only after all blocking jobs finish',async()=>{
  const f=await fixture();try{
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
    const service:NativeJob={id:'job_service',kind:'shell',persistent:true,sessionID:'ses_child',status:'running',started:1};
    f.legacyApi.snapshots.set('ses_child',snapshot('ses_child',{status:'idle',terminal:'completed',messageIds:['msg_done'],result:{messageId:'msg_done',text:'Ready',outcome:'completed'}}));
    for(const kind of ['shell','codemode','video','future']){
      f.nativeApi.jobRows=[service,{...service,id:'job_work',kind,persistent:kind!=='shell'}];
      await f.supervisor.observe(t.taskId,'ses_parent');
      assert.equal(f.supervisor.status(t.taskId,'ses_parent').phase,'active',kind);
    }
    f.nativeApi.jobRows=[service];
    await f.supervisor.observe(t.taskId,'ses_parent');
    assert.equal(f.supervisor.status(t.taskId,'ses_parent').phase,'terminal');
  }finally{await f.close();}
});

test('a persistent shell cannot certify process termination after cancellation',async()=>{
  const f=await fixture();try{
    const t=await f.native.prepare(input,f.ctx);await f.native.bind(t,'ses_child',f.ctx.signal);await f.native.finish(t.taskId,true);
    f.nativeApi.jobRows=[{id:'job_service',kind:'shell',persistent:true,sessionID:'ses_child',status:'running',started:1}];
    await f.native.cancel('ses_parent',t.taskId);
    f.legacyApi.snapshots.set('ses_child',snapshot('ses_child',{status:'idle',terminal:'failed',executionStopConfirmed:true,messageIds:['msg_stopped']}));
    await f.supervisor.observe(t.taskId,'ses_parent');
    assert.equal(f.supervisor.status(t.taskId,'ses_parent').health,'cancel_unknown');
    f.nativeApi.jobRows=[];
    await f.supervisor.observe(t.taskId,'ses_parent');
    assert.equal(f.supervisor.status(t.taskId,'ses_parent').phase,'terminal');
  }finally{await f.close();}
});
