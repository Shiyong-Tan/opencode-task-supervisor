import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryCheckpoint } from '../src/native-recovery.ts';
import type { NativeAlert } from '../src/native-ledger.ts';
import { NativeTaskApi } from '../src/native-task-api.ts';

test('only known consumed inputs can trigger a bounded recovery check',()=>{
 for(const state of ['prepared','submitting','submitted','unknown'] as const)
  assert.equal(recoveryCheckpoint({state,observedAt:1000} as NativeAlert,100000).due,false);
 assert.equal(recoveryCheckpoint({state:'observed',observedAt:1000} as NativeAlert,61000).due,true);
 assert.equal(recoveryCheckpoint({state:'handled',handledAt:2000} as NativeAlert,61999).due,false);
 assert.equal(recoveryCheckpoint({state:'handled',handledAt:2000,resolved:true} as NativeAlert,100000).due,false);
 assert.equal(recoveryCheckpoint({state:'handled',handledAt:2000,recoveryStep:2} as NativeAlert,100000).state,'needs_attention');
 assert.equal(recoveryCheckpoint({state:'handled'} as NativeAlert,100000).due,false);
});

test('pending-input diagnostics strip payloads and reject malformed inbox facts',async()=>{
 let data:unknown=[{id:'msg_queued',delivery:'steer',time:{created:1000},payload:{text:'private task'},extra:'private'}];
 const api=new NativeTaskApi({baseUrl:'http://127.0.0.1:42000',directory:process.cwd(),authorization:'',isCurrent:()=>true,
  fetch:async()=>new Response(JSON.stringify({data}),{headers:{'content-type':'application/json'}})});
 assert.deepEqual(await api.pendingInputs('ses_child'),[{id:'msg_queued',delivery:'steer',createdAt:1000}]);
 data=[{id:'msg_x',delivery:'invalid',time:{created:1000}}];await assert.rejects(api.pendingInputs('ses_child'),/Invalid native recovery/);
});

test('explicit cancellation clears only original-task queued inputs and preserves foreign or quoted metadata',async()=>{
 const removed:string[]=[],scope={version:1,sessionId:'ses_parent',taskId:'msg_A'};
 const original=`<oc-ui-internal>\n${JSON.stringify(scope)}\nPrivate instructions\n</oc-ui-internal>\nOriginal follow-up`;
 const rows=[{id:'msg_owned',sessionID:'ses_child',type:'user',payload:{text:original}},
  {id:'msg_foreign',sessionID:'ses_child',type:'user',payload:{metadata:{ocUiTask:{...scope,taskId:'msg_B'}},text:original}},
  {id:'msg_quoted',sessionID:'ses_child',type:'user',payload:{text:'A quoted example: '+original}},
  {id:'msg_unknown',sessionID:'ses_child',type:'user',payload:{text:'Unverified input'}}];
 const api=new NativeTaskApi({baseUrl:'http://127.0.0.1:42000',directory:process.cwd(),authorization:'',isCurrent:()=>true,
  fetch:async(url,init)=>{
   const path=new URL(String(url)).pathname;
   if(init?.method==='DELETE'){removed.push(path.split('/').at(-1)!);return new Response(JSON.stringify({data:true}),{headers:{'content-type':'application/json'}});}
   const data=path.endsWith('/inbox')?rows:{id:'ses_child',parentID:'ses_parent',location:{directory:process.cwd()}};
   return new Response(JSON.stringify({data}),{headers:{'content-type':'application/json'}});
  }});
 assert.deepEqual(await api.cancelTaskInputs('ses_child','ses_parent','msg_A'),{cancelledIds:['msg_owned'],retainedIds:['msg_foreign','msg_quoted','msg_unknown']});
 assert.deepEqual(removed,['msg_owned']);
});
