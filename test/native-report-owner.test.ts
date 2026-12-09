import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeReportOwner } from '../src/native-report-owner.ts';
import type { NativeInvocation } from '../src/native-ledger.ts';
import type { NativeTaskApi } from '../src/native-task-api.ts';

const invocation=(name:string):NativeInvocation=>({taskId:'task_'+name,attemptId:'attempt_'+name,parentSessionId:'ses_parent',rootId:'msg_'+name,
  assistantId:'msg_call'+name,callId:'call_'+name,childSessionId:'ses_child',agent:'coder',title:'Same title',submission:'accepted',jobSeen:true,settled:true});
const call=(t:NativeInvocation)=>({id:t.assistantId,type:'assistant',content:[{type:'tool',id:t.callId,name:'subagent',state:{status:'completed',metadata:{sessionID:'ses_child'}}}]});
const report=(id:string)=>({id,type:'synthetic',metadata:{source:'subagent',childID:'ses_child',state:'completed'}});
const signal=new AbortController().signal;
const api=(rows:Record<string,unknown>[])=>({messagePage:async(_id:string,cursor?:string)=>{const reversed=[...rows].reverse(),offset=Number(cursor||0),data=reversed.slice(offset,offset+2);return {data,...(offset+data.length<rows.length?{next:String(offset+data.length)}:{})};}} as unknown as NativeTaskApi);

test('sequential reuse across roots resolves the matching report, including an older report read after later calls',async()=>{
  const a=invocation('A'),b=invocation('B'),c=invocation('C');
  const rows=[call(a),report('msg_reportA'),call(b),{id:'msg_unrelatedUser',type:'user'},report('msg_reportB'),call(c),report('msg_reportC')];
  assert.equal(await nativeReportOwner(api(rows),'ses_parent','msg_reportB','ses_child',[a,b,c],signal),'msg_B');
  assert.equal(await nativeReportOwner(api(rows),'ses_parent','msg_reportA','ses_child',[a,b,c],signal),'msg_A');
  assert.equal(await nativeReportOwner(api(rows),'ses_parent','msg_reportC','ses_child',[a,b,c],signal),'msg_C');
});
test('overlapping attempts from different roots never choose the latest root',async()=>{
  const a=invocation('A'),b=invocation('B');
  await assert.rejects(nativeReportOwner(api([call(a),call(b),report('msg_report')]),'ses_parent','msg_report','ses_child',[a,b],signal),/overlapping/);
});
test('missing history or mismatched native call evidence cannot authorize dispatch',async()=>{
  const a=invocation('A'),b=invocation('B');
  await assert.rejects(nativeReportOwner(api([call(b),report('msg_report')]),'ses_parent','msg_report','ses_child',[a,b],signal),/incomplete/);
  const wrong=call(a);wrong.content[0]!.id='call_other';
  await assert.rejects(nativeReportOwner(api([wrong,report('msg_reportA'),call(b),report('msg_report')]),'ses_parent','msg_report','ses_child',[a,b],signal),/evidence/);
});
test('a duplicate report without a new dispatch and a nonterminal report remain unowned',async()=>{
  const a=invocation('A'),b=invocation('B');
  await assert.rejects(nativeReportOwner(api([call(a),report('msg_old'),report('msg_duplicate'),call(b)]),'ses_parent','msg_duplicate','ses_child',[a,b],signal),/missing dispatch/);
  const running=report('msg_running');running.metadata.state='running';
  await assert.rejects(nativeReportOwner(api([call(a),running]),'ses_parent','msg_running','ses_child',[a],signal),/terminal report/);
});
