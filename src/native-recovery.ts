import type { NativeAlert } from './native-ledger.ts';
import type { NativeTaskApi } from './native-task-api.ts';

export const recoveryDelayMs=60_000;
export const recoveryLimit=2;
/** Receipt acknowledgement is not task recovery. Never repeat an uncertain send. */
export function recoveryCheckpoint(alert:NativeAlert,now:number) {
  const step=alert.recoveryStep??0;
  const at=alert.handledAt??alert.observedAt;
  const eligible=!alert.resolved&&['observed','handled'].includes(alert.state);
  const checkAt=eligible&&step<recoveryLimit&&at!==undefined?at+recoveryDelayMs:undefined;
  return {step,limit:recoveryLimit,checkAt:checkAt??null,due:checkAt!==undefined&&now>=checkAt,
    state:alert.resolved?'resolved':step>=recoveryLimit?'needs_attention':eligible?'awaiting_recovery':'awaiting_delivery'};
}

/** Bounded diagnostic facts, never command arguments, output or a stop certificate. */
export async function inspectNativeRecovery(api:NativeTaskApi,parent:string,child:string,now:number) {
  const session=await api.session(child);
  if(session.parentID!==parent)throw Error('Native recovery child ancestry mismatch');
  const [page,jobs,inbox]=await Promise.all([api.messagePage(child),api.jobs(child),api.pendingInputs(child)]);
  const latest=page.data.find(row=>row.type==='assistant');
  const tools=latest&&Array.isArray(latest.content)?latest.content.filter((part:Record<string,unknown>)=>part.type==='tool').slice(0,32).map((part:Record<string,unknown>)=>{
    const state=part.state as Record<string,unknown>|undefined,time=part.time as {ran?:number;completed?:number}|undefined;
    return {name:part.name,status:state?.status,started:typeof time?.ran==='number',completed:typeof time?.completed==='number'};
  }):[];
  return {available:true,latestAssistantId:latest?.id??null,latestFinish:latest?.finish??null,tools,
    runningJobs:jobs.filter(job=>job.status==='running').map(job=>({id:job.id,kind:job.kind,...(job.kind==='shell'&&job.persistent===true?{persistent:true}:{})})),
    pendingInputs:inbox.map(row=>({id:row.id,delivery:row.delivery,ageMs:Math.max(0,now-row.createdAt)})),
    next:inbox.length?'A follow-up is still queued. Do not send another instruction blindly; inspect why the child cannot consume it.':
      tools.some(tool=>tool.status==='streaming'&&!tool.started)?'Tool arguments are still streaming; tool execution is not established. Inspect model/transport progress.':'Inspect model, tool and process evidence before choosing recovery.'};
}
