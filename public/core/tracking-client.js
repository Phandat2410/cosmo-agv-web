// One job in flight; frames are not queued. Ignore results from old selections or stale video.
export class TrackingClient {
  constructor(worker,onResult,{clock=()=>performance.now(),maxAge=500}={}){
    this.worker=worker;this.onResult=onResult;this.clock=clock;this.maxAge=maxAge;this.generation=0;this.sequence=0;this.pending=null;this.template=false;this.state='UNLOCKED';this.lastSent=-Infinity;this.failed=!worker;
    if(!worker){this.state="ERROR";return;}
    worker.onmessage=({data})=>this.receive(data);
    worker.onerror=()=>{this.failed=true;this.pending=null;this.template=false;this.state='ERROR';this.onResult({type:'error',point:null,state:'ERROR',error:'Không thể chạy luồng tracking.'});};
  }
  clear(){this.generation++;this.pending=null;this.template=false;this.state='UNLOCKED';this.lastSent=-Infinity;if(!this.failed)this.worker.postMessage({type:'clear',generation:this.generation});}
  lock(gray,w,h,u,v,at){this.clear();if(this.failed)return false;this.template=true;this.state='ACQUIRING';return this.send('lock',gray,w,h,at,{u,v});}
  update(gray,w,h,at){if(!this.template||this.pending||this.failed||at<=this.lastSent)return false;return this.send('update',gray,w,h,at);}
  send(type,gray,w,h,at,extra={}){
    const id=++this.sequence;this.pending={id,type,at,invalid:false};this.lastSent=at;
    // Structured clone retains the exact frame for the settings preview.
    try{this.worker.postMessage({type,generation:this.generation,id,gray,w,h,at,...extra});return true;}catch(err){this.pending=null;this.template=false;this.state="ERROR";this.failed=true;return false;}
  }
  markLost(){if(!this.template)return;if(this.pending)this.pending.invalid=true;if(this.state!=='LOST'){this.state='LOST';this.worker.postMessage({type:'lost',generation:this.generation});}}
  receive(m){
    if(m.generation!==this.generation||!this.pending||m.id!==this.pending.id)return;
    const job=this.pending;this.pending=null;
    if(m.state==='ERROR'){this.template=false;this.state='ERROR';this.onResult(m);return;}
    this.template=!!m.template;
    if(job.invalid||this.clock()-job.at>=this.maxAge){this.state='LOST';if(this.template)this.worker.postMessage({type:'lost',generation:this.generation});this.onResult({...m,point:null,state:'LOST',stale:true});return;}
    this.state=m.state;this.onResult(m);
  }
}
// Live tracking has its own display state, independent from completed simulation data.
export function liveTrackingPoint({point,state,at,cameraAt,now,project,maxAge=500}){
  if(!point||state!=='LOCKED'||now-at>=maxAge||now-cameraAt>=maxAge)return null;
  const p=project(point.u,point.v);return p&&Number.isFinite(p.x)&&Number.isFinite(p.y)?p:null;
}
