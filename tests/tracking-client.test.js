import test from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {TrackingClient,liveTrackingPoint} from '../public/core/tracking-client.js';
import {PointTracker} from '../public/core/tracker.js';
class MockWorker { messages=[];postMessage(m){this.messages.push(m);} respond(m){this.onmessage({data:m});}}
const gray=new Uint8Array(480*270);
function reply(worker,job,extras={}){worker.respond({generation:job.generation,id:job.id,type:job.type,at:job.at,state:'LOCKED',template:true,point:{u:.5,v:.5,score:.95},...extras});}
test('tracking client allows only one outstanding frame and ignores previous selections',()=>{
 const w=new MockWorker(),out=[];let now=100;const t=new TrackingClient(w,m=>out.push(m),{clock:()=>now});
 assert(t.lock(gray,480,270,.5,.5,100));const old=w.messages.at(-1);assert(!t.update(gray,480,270,101));
 assert(t.lock(gray,480,270,.2,.2,102));const job=w.messages.at(-1);now=110;reply(w,old);assert.equal(out.length,0);reply(w,job);assert.equal(t.state,'LOCKED');assert.equal(out.length,1);
 assert(t.update(gray,480,270,120));assert(!t.update(gray,480,270,121));now=125;reply(w,w.messages.at(-1));assert(t.update(gray,480,270,130));
});
test('late or invalidated frames cannot reauthorize tracking',()=>{
 const w=new MockWorker(),out=[];let now=0;const t=new TrackingClient(w,m=>out.push(m),{clock:()=>now});t.lock(gray,480,270,.5,.5,0);now=501;reply(w,w.messages.at(-1));assert.equal(t.state,'LOST');assert.equal(out.at(-1).point,null);assert(t.template);
 t.update(gray,480,270,510);const job=w.messages.at(-1);t.markLost();now=520;reply(w,job);assert.equal(t.state,'LOST');assert.equal(out.at(-1).point,null);
 t.clear();reply(w,job);assert.equal(t.state,'UNLOCKED');assert(!t.template);
});
test('metric point changes with each observed frame, not with the origin; rejects stale and invalid samples',()=>{
 const s={state:'LOCKED',at:100,cameraAt:110,now:120,project:(u,v)=>({x:(u-.5)*600,y:(.5-v)*340})};
 assert.deepEqual(liveTrackingPoint({...s,point:{u:.5,v:.5}}),{x:0,y:0});
 const p=liveTrackingPoint({...s,point:{u:.6,v:.4}});assert(Math.abs(p.x-60)<1e-8&&Math.abs(p.y-34)<1e-8);
 assert.equal(liveTrackingPoint({...s,point:{u:.6,v:.4},now:601}),null);assert.equal(liveTrackingPoint({...s,point:{u:.6,v:.4},state:'RECOVERING'}),null);assert.equal(liveTrackingPoint({...s,point:{u:.6,v:.4},project:()=>({x:NaN,y:0})}),null);
});
function patch(cx,cy,angle=0,scale=1,brightness=0){const w=480,h=270,a=new Uint8Array(w*h).fill(115);for(let j=-27;j<=27;j++)for(let i=-27;i<=27;i++){const u=(i*Math.cos(angle)+j*Math.sin(angle))/scale,v=(-i*Math.sin(angle)+j*Math.cos(angle))/scale;if(Math.abs(u)<23&&Math.abs(v)<23){const z=120+35*Math.sin(u*.33+v*.18)+28*Math.cos(v*.41-u*.17)+25*Math.sin(u*.81-v*.55)+17*Math.cos(u*.15+v*.93)+brightness;a[(cy+j)*w+cx+i]=Math.max(0,Math.min(255,Math.round(z)));}}return a;}
const atPoint=(p,x,y)=>{assert(p);assert(Math.abs(p.u*479-x)<1.5);assert(Math.abs(p.v*269-y)<1.5);};
test('480p tracker follows a large jump and then reversal without changing the selected reference',()=>{const t=new PointTracker(16,40);assert(t.lock(patch(100,100),480,270,100/479,100/269));const ref=t.template;atPoint(t.update(patch(106,108,0,1,20),480,270,33),106,108);atPoint(t.update(patch(310,180),480,270,66),310,180);atPoint(t.update(patch(307,176),480,270,99),307,176);assert.equal(t.template,ref);});
test('480p tracker reacquires original point after occlusion using two new frames',()=>{const t=new PointTracker(16,40);assert(t.lock(patch(100,100),480,270,100/479,100/269));assert.equal(t.update(gray,480,270,33),null);assert.equal(t.update(patch(300,180),480,270,66),null);assert.equal(t.state,'RECOVERING');atPoint(t.update(patch(306,178),480,270,99),306,178);});
test('480p tracker supports combined rotation and modest scale changes',()=>{const t=new PointTracker(16,40);assert(t.lock(patch(100,100),480,270,100/479,100/269));atPoint(t.update(patch(105,105,Math.PI/12,1.14),480,270,33),105,105);});
test('actual module worker returns selected point and updates it on a new frame',async()=>{
 const url=new URL('../public/core/tracking-worker.js',import.meta.url).href;
 const worker=new Worker(`const {parentPort}=require('node:worker_threads');global.self={postMessage:m=>parentPort.postMessage(m)};import(${JSON.stringify(url)}).then(()=>{parentPort.on('message',data=>self.onmessage({data}));parentPort.postMessage({ready:true});});`,{eval:true});
 const next=()=>new Promise((resolve,reject)=>{worker.once('message',resolve);worker.once('error',reject);});
 try{await next();worker.postMessage({type:'clear',generation:1});let result=next();worker.postMessage({type:'lock',generation:1,id:1,at:0,gray:patch(100,100),w:480,h:270,u:100/479,v:100/269});let m=await result;assert.equal(m.state,'LOCKED');atPoint(m.point,100,100);result=next();worker.postMessage({type:'update',generation:1,id:2,at:33,gray:patch(120,105),w:480,h:270});m=await result;assert.equal(m.id,2);assert.equal(m.at,33);atPoint(m.point,120,105);}finally{await worker.terminate();}
});
