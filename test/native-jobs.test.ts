import test from 'node:test';
import assert from 'node:assert/strict';
import { NativeTaskApi } from '../src/native-task-api.ts';

function jobs(data:unknown[]){
  const api=new NativeTaskApi({baseUrl:'http://127.0.0.1:42000',directory:process.cwd(),authorization:'',isCurrent:()=>true,
    fetch:async()=>Response.json({data})});
  return api.jobs('ses_child');
}
const row={id:'job_A',sessionID:'ses_child',kind:'shell',time:{started:1},status:'running'};

test('native job lists retain mixed and future kinds and trust only boolean shell persistence',async()=>{
  const kinds=['shell','shell','shell','image','video','codemode','future_kind','subagent'];
  const result=await jobs(kinds.map((kind,i)=>({...row,id:'job_'+i,kind,persistent:[true,false,'true'][i]??true,
    ...(kind==='subagent'?{childSessionID:'ses_nested'}:{})})));
  assert.deepEqual(result.map(j=>j.kind),kinds);
  assert.deepEqual(result.map(j=>j.persistent),[true,false,undefined,undefined,undefined,undefined,undefined,undefined]);
  assert.equal(result.at(-1)?.childSessionID,'ses_nested');
});
test('invalid common fields and unbound subagents fail closed',async()=>{
  for(const bad of [{kind:'subagent'},{kind:''},{kind:42},{status:['completed']},{status:'other'},{time:{}},{id:''}]){
    await assert.rejects(jobs([row,{...row,...bad}]),/Unknown native job schema/);
  }
});
