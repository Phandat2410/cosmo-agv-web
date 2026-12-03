// One writer; STOP clears queued commands. An in-flight write cannot be recalled.
export class SerialQueue {
  constructor(onError=()=>{}) { this.onError=onError; this.queue=[]; this.busy=false; this.writer=null; }
  attach(writer) { this.writer=writer; }
  send(payload, priority=false) { if(!this.writer) return Promise.resolve(false); return new Promise(resolve=>{ const motion=Object.hasOwn(payload,'w'); const heartbeat=payload.cmd==='HEARTBEAT'; if(priority || motion || heartbeat) { this.queue=this.queue.filter(e=>{if(priority || (motion && e.motion) || (heartbeat && e.heartbeat)){e.resolve(false);return false;}return true;}); } if(this.queue.length>=16){resolve(false);return;} this.queue.push({payload,motion,heartbeat,resolve}); this.drain(); }); }
  async drain(){if(this.busy)return;this.busy=true;try{while(this.writer && this.queue.length){const e=this.queue.shift();try{await this.writer.write(new TextEncoder().encode(JSON.stringify(e.payload)+'\n'));e.resolve(true);}catch(err){e.resolve(false);this.clear();this.onError(err);break;}}}finally{this.busy=false;}}
  clear(){for(const e of this.queue)e.resolve(false);this.queue=[];}
  async close(){this.clear();const w=this.writer;this.writer=null;if(w){try{await w.abort();}catch{}try{w.releaseLock();}catch{}}}
}
