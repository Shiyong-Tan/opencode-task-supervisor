import { createHash, randomUUID } from 'node:crypto';
import { open, realpath, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { NativeInvocation, NativeAlert } from './native-ledger.ts';

export type ReportOwner = Pick<NativeInvocation,'assistantId'|'callId'|'taskId'|'rootId'|'submission'>;
type Call = Pick<NativeInvocation,'parentSessionId'|'assistantId'|'callId'>;
interface Page {
  previous?: string;
  calls: (Call & {taskId:string;rootId:string;childSessionId?:string})[];
  alerts: {parentSessionId:string;messageId:string;rootId:string}[];
}
export const isDigest=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const digest=(data:string)=>createHash('sha256').update(data).digest('hex');
const callKey=(c:Call)=>[c.parentSessionId,c.assistantId,c.callId].join(':');

// The signed working ledger authenticates the newest page by digest. Each
// immutable page authenticates its predecessor. No file discovery or trust in
// orphaned files from an interrupted write.
export class NativeHistory {
  private readonly calls=new Set<string>();
  private readonly owners=new Map<string,ReportOwner[]>();
  private readonly alerts=new Map<string,string>();
  constructor(private readonly directory:string){}
  has(call:Call){return this.calls.has(callKey(call));}
  reports(parent:string,child:string){return this.owners.get(parent+':'+child)??[];}
  alertRoot(parent:string,message:string){return this.alerts.get(parent+':'+message);}
  private index(page:Page){
    for(const c of page.calls){
      this.calls.add(callKey(c));
      if(!c.childSessionId)continue; // Joined calls never own a report.
      const key=c.parentSessionId+':'+c.childSessionId;
      const rows=this.owners.get(key)??[];
      rows.push({assistantId:c.assistantId,callId:c.callId,taskId:c.taskId,rootId:c.rootId,submission:'accepted'});
      this.owners.set(key,rows);
    }
    for(const a of page.alerts)this.alerts.set(a.parentSessionId+':'+a.messageId,a.rootId);
  }
  private async read(hash:string){
    if(!isDigest(hash))throw Error('Invalid native history reference');
    const path=join(this.directory,'history-'+hash+'.json');
    if(await realpath(path)!==path)throw Error('Redirected native history');
    const file=await open(path,'r');
    try{
      if((await file.stat()).size>2*1024*1024)throw Error('Native history page too large');
      const data=await file.readFile('utf8');
      if(digest(data)!==hash)throw Error('Native history integrity mismatch');
      return JSON.parse(data) as Page;
    }finally{await file.close();}
  }
  async load(head?:string){
    while(head){
      const page=await this.read(head);
      this.index(page);
      head=page.previous;
    }
  }
  async stage(previous:string|undefined,rows:NativeInvocation[],alerts:NativeAlert[]){
    const page:Page={previous,
      calls:rows.map(({taskId,parentSessionId,assistantId,callId,rootId,childSessionId,joinedTo})=>
        ({taskId,parentSessionId,assistantId,callId,rootId,childSessionId:joinedTo?undefined:childSessionId})),
      alerts:alerts.map(({receipt:{parentSessionId,messageId,rootId}})=>({parentSessionId,messageId,rootId}))};
    const data=JSON.stringify(page),head=digest(data);
    if(Buffer.byteLength(data)>2*1024*1024)throw Error('Native history page too large');
    const path=join(this.directory,'history-'+head+'.json'),tmp=join(this.directory,'history-'+randomUUID()+'.next');
    const file=await open(tmp,'wx',0o600);
    try{
      try{await file.writeFile(data);await file.sync();}finally{await file.close();}
      await rename(tmp,path);
    }finally{await unlink(tmp).catch(e=>{if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;});}
    return {head,commit:()=>this.index(page)};
  }
}
