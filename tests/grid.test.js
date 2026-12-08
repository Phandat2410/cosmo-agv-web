import test from 'node:test';import assert from 'node:assert/strict';import {detectGrid,snapGrid,project} from '../public/core/grid.js';
test('synthetic 50cm tile lattice estimates spacing and rejects flat image',()=>{const w=320,h=180,a=new Uint8Array(w*h);for(let y=0;y<h;y++)for(let x=0;x<w;x++)a[y*w+x]=((x-9+320)%32===0||(y-13+320)%32===0)?70:150;const g=detectGrid(a,w,h);assert(g);assert(Math.abs(g.x.spacing-32)<2);assert(Math.abs(g.y.spacing-32)<2);assert.equal(detectGrid(new Uint8Array(w*h).fill(100),w,h),null);});
test('start snaps to nearest fixed 50cm intersection, including negatives',()=>{assert.deepEqual(snapGrid({x:73,y:-87}),{x:50,y:-100});assert.deepEqual(snapGrid({x:127,y:22}),{x:150,y:0});});
test('homogeneous projection rejects singular denominator',()=>{assert.equal(project([1,0,0,0,1,0,0,0,0],2,3),null);assert.deepEqual(project([2,0,1,0,3,-1,0,0,1],2,3),{x:5,y:8});});

import {centeredGrid,previewToRaw,rawToPreview,gridExtent} from '../public/core/grid.js';
test('center nearest tile intersection becomes exact zero and 16:9 view is symmetric',()=>{
  const H=[.003,0,.17,0,.005333333333333333,.21,0,0,1], inv=[1/.003,0,-.17/.003,0,1/.005333333333333333,-.21/.005333333333333333,0,0,1];
  const g=centeredGrid(H,inv);assert(g);const p=project(g.H,0,0);assert(Math.abs(p.x-.47)<1e-9);assert(Math.abs(p.y-(.21+.005333333333333333*50))<1e-9);
  assert.equal(g.bounds.xMin,-g.bounds.xMax);assert.equal(g.bounds.yMin,-g.bounds.yMax);assert(Math.abs(g.bounds.xMax/g.bounds.yMax-16/9)<1e-10);
  const q=rawToPreview(p.x,p.y,g.inverse,g.bounds);assert(Math.abs(q.u-.5)<1e-9&&Math.abs(q.v-.5)<1e-9);
});
test('rotated camera grid is detected and preview click maps back to raw marker',()=>{
  const w=320,h=180,a=new Uint8Array(w*h),angle=12*Math.PI/180;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const u=(x-160)*Math.cos(angle)+(y-90)*Math.sin(angle),v=-(x-160)*Math.sin(angle)+(y-90)*Math.cos(angle);a[y*w+x]=(Math.abs(u-Math.round(u/32)*32)<.7||Math.abs(v-Math.round(v/32)*32)<.7)?60:150;}
  const fit=detectGrid(a,w,h);assert(fit);assert(Math.abs(fit.x.slope+Math.tan(angle))<.04);assert(Math.abs(fit.y.slope-Math.tan(angle))<.04);
  const [p,q,,r]=fit.corners;const A=(q.u-p.u)/50,B=(r.u-p.u)/50,C=(q.v-p.v)/50,D=(r.v-p.v)/50,det=A*D-B*C;
  const H=[A,B,p.u,C,D,p.v,0,0,1],inv=[D/det,-B/det,(-D*p.u+B*p.v)/det,-C/det,A/det,(C*p.u-A*p.v)/det,0,0,1];
  const g=centeredGrid(H,inv);assert(g);const raw={u:.61,v:.56};const view=rawToPreview(raw.u,raw.v,g.inverse,g.bounds);const back=previewToRaw(view.u,view.v,g.H,g.bounds);assert(back);assert(Math.abs(back.u-raw.u)<1e-9&&Math.abs(back.v-raw.v)<1e-9);
  const a0=project(g.H,0,0),ax=project(g.H,50,0),ay=project(g.H,0,50);const v0=rawToPreview(a0.x,a0.y,g.inverse,g.bounds),vx=rawToPreview(ax.x,ax.y,g.inverse,g.bounds),vy=rawToPreview(ay.x,ay.y,g.inverse,g.bounds);assert(Math.abs(vx.v-v0.v)<1e-9);assert(Math.abs(vy.u-v0.u)<1e-9);
  assert.equal(previewToRaw(-5,-5,g.H,g.bounds),null);
});

test('custom tile size rebases center and scales all metric coordinates',()=>{const H=[.005,0,.2,0,.00888888888888889,.2,0,0,1],I=[200,0,-40,0,112.5,-22.5,0,0,1];const g=centeredGrid(H,I,25);assert(g);const p=project(g.H,0,0);assert(Math.abs(p.x-.45)<1e-9);assert(Math.abs(p.y-(.2+25*.00888888888888889))<1e-9);assert.deepEqual(snapGrid({x:14,y:-39},25),{x:25,y:-50});assert.equal(centeredGrid(H,I,0),null);});
test('partially covered lattice is recovered from uncovered segments',()=>{const w=320,h=180,a=new Uint8Array(w*h);for(let y=0;y<h;y++)for(let x=0;x<w;x++)a[y*w+x]=(x>=90&&x<224&&y>=35&&y<137)?132:((x-9+320)%32===0||(y-13+320)%32===0)?70:150;const g=detectGrid(a,w,h);assert(g);assert(Math.abs(g.x.spacing-32)<2&&Math.abs(g.y.spacing-32)<2);});
test('full footprint includes partial edge cells and does not count padded 16:9 area',()=>{assert.deepEqual(gridExtent([{x:-62,y:-12},{x:112,y:-12},{x:112,y:64},{x:-62,y:64}],50),{cols:5,rows:3,x:{first:-2,last:3},y:{first:-1,last:2}});});

test('faint grout lines with illumination gradient and clutter retain true tile pitch',()=>{
 const w=480,h=270,a=new Uint8Array(w*h),angle=-.045;
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const u=(x-240)*Math.cos(angle)+(y-135)*Math.sin(angle),v=-(x-240)*Math.sin(angle)+(y-135)*Math.cos(angle);
   const grout=Math.min(Math.abs(u-Math.round(u/37)*37),Math.abs(v-Math.round(v/37)*37));
   let level=135+.08*x+.06*y+7*Math.sin(x/80)+2*Math.sin(x*17+y*31)-(grout<.8?18:0);
   if(x>372||x<45&&y<60)level=70+45*Math.sin(x*3+y*2);
   if(x>130&&x<172&&y>110&&y<170)level=220;
   a[y*w+x]=Math.max(0,Math.min(255,level));
 }
 const g=detectGrid(a,w,h);assert(g);assert(Math.abs(g.x.spacing-37)<2);assert(Math.abs(g.y.spacing-37)<2);assert(g.refined);
});
test('inscribed rotated camera crop has no out-of-image corners',()=>{
 const a=.24,c=Math.cos(a),s=Math.sin(a),w=480,h=270,k=1.1;
 const H=[c*k/w,-s*k/w,.5,s*k/h,c*k/h,.5,0,0,1];
 const I=[c*w/k,s*h/k,-(c*w+s*h)/2/k,-s*w/k,c*h/k,(s*w-c*h)/2/k,0,0,1];
 const g=centeredGrid(H,I,50);assert(g);assert(g.corners.every(p=>p.u>=0&&p.u<=1&&p.v>=0&&p.v<=1));
 assert(Math.abs(g.bounds.xMax/g.bounds.yMax-16/9)<1e-9);
});
test('isolated edges without a two-dimensional periodic lattice are rejected',()=>{
 const w=480,h=270,a=new Uint8Array(w*h);for(let y=0;y<h;y++)for(let x=0;x<w;x++)a[y*w+x]=x>130&&x<280&&y>50&&y<200?65:140;
 assert.equal(detectGrid(a,w,h),null);
});
