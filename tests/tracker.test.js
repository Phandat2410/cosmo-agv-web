import test from 'node:test';
import assert from 'node:assert/strict';
import {PointTracker,translatePose} from '../public/core/tracker.js';
function image(dx=0,dy=0){const w=80,h=60,a=new Uint8Array(w*h);for(let y=-8;y<=8;y++)for(let x=-8;x<=8;x++)a[(30+dy+y)*w+40+dx+x]=((x+11)*71+(y+13)*137+x*y*19)&255;return a;}
test('locked point follows translated textured patch',()=>{const t=new PointTracker();assert(t.lock(image(),80,60,40/79,30/59));const p=t.update(image(5,-4),80,60);assert(p);assert.equal(Math.round(p.u*79),45);assert.equal(Math.round(p.v*59),26);});
test('reject flat or edge patch',()=>{const t=new PointTracker();assert.equal(t.lock(new Uint8Array(4800),80,60,.5,.5),false);assert.equal(t.lock(image(),80,60,0,0),false);});
test('lost tracking latches until explicit new lock',()=>{const t=new PointTracker();assert(t.lock(image(),80,60,40/79,30/59));assert.equal(t.update(new Uint8Array(4800),80,60),null);assert.equal(t.state,'LOST');assert.equal(t.update(image(),80,60),null);});
test('reference and pose start at selected origin without changing velocity',()=>{const base={x:20,y:10,xref:30,yref:40,v:.1};const origin={x:100,y:-25};assert.deepEqual(translatePose(base,origin,base),{x:100,y:-25,xref:100,yref:-25,v:.1});assert.equal(translatePose({...base,xref:35},origin,base).xref,105);});
