import test from 'node:test';
import assert from 'node:assert/strict';
import { NativeTaskApi } from '../src/native-task-api.ts';
import { nativeAlertPrompt } from '../src/native-alert-prompt.ts';
import type { NativeReceipt } from '../src/native-supervision-protocol.ts';

const receipt:NativeReceipt={schemaVersion:1,integrationId:'a'.repeat(64),parentSessionId:'ses_parent',rootId:'msg_A',assistantId:'msg_dispatchA',callId:'call_A',childSessionId:'ses_child',taskId:'task_A',attemptId:'attempt_A',alertId:'alert_A',messageId:'msg_alert'};
test('GUI routing is recognized only on the exact original registered user input',async()=>{
 let row:Record<string,unknown>={id:'msg_A',type:'user',metadata:{ocUiTask:{version:1,sessionId:'ses_parent',taskId:'msg_A'}}};
 const api=new NativeTaskApi({baseUrl:'http://127.0.0.1:42000',directory:process.cwd(),authorization:'',isCurrent:()=>true,
  fetch:async(url,init)=>{assert.equal(init?.method,'GET');assert.match(String(url),/session\/ses_parent\/message\/msg_A$/);return new Response(JSON.stringify({data:row}),{headers:{'content-type':'application/json'}});}});
 assert.equal(await api.hasGuiTask('ses_parent','msg_A'),true);
 row={...row,type:'synthetic'};assert.equal(await api.hasGuiTask('ses_parent','msg_A'),false);
 row={...row,type:'user',metadata:{ocUiTask:{version:1,sessionId:'ses_other',taskId:'msg_A'}}};assert.equal(await api.hasGuiTask('ses_parent','msg_A'),false);
 row={...row,id:'msg_B'};await assert.rejects(api.hasGuiTask('ses_parent','msg_A'),/identity mismatch/);
});

test('non-GUI and Goal alerts preserve their native identity without inventing private GUI tasks',()=>{
 const result=nativeAlertPrompt(receipt,'Native task','suspected_stall','No progress',false);
 assert.ok(!result.text.includes('<oc-ui-internal>'));assert.ok(!('ocUiTask' in result.metadata));
 assert.equal(result.metadata.rootId,receipt.rootId);assert.match(result.text,/First call supervisor_native_status/);
});
