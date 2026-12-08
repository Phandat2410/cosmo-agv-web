import {PointTracker} from './tracker.js';
const tracker=new PointTracker(16,40);
let generation=0;
self.onmessage=({data:m})=>{
  if(m.type==='clear'){generation=m.generation;tracker.clear();return;}
  if(m.type==='lost'){if(m.generation===generation)tracker.markLost();return;}
  if(m.generation!==generation)return;
  try{
    let point=null;
    if(m.type==='lock'){
      if(tracker.lock(m.gray,m.w,m.h,m.u,m.v))point={u:tracker.point.x/(m.w-1),v:tracker.point.y/(m.h-1),score:1};
    }else if(m.type==='update')point=tracker.update(m.gray,m.w,m.h,m.at);
    else return;
    self.postMessage({generation,id:m.id,type:m.type,at:m.at,point,state:tracker.state,template:!!tracker.template});
  }catch(err){tracker.clear();self.postMessage({generation,id:m.id,type:m.type,at:m.at,state:'ERROR',template:false,point:null,error:String(err.message||err)});}
};
