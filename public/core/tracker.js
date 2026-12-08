// Fixed appearance reference; fast local prediction + expanded and full-frame search.
// Reacquisition never grants motion permission. No automatic template drift.
export class PointTracker {
  constructor(radius=8,search=24){this.r=radius;this.search=search;this.clear();}
  clear(){this.template=null;this.point=null;this.state='UNLOCKED';this.velocity={x:0,y:0};this.candidate=null;this.frameSize=null;this.templates=[];this.angleIndex=0;this.rotationCursor=0;this.scaleIndex=0;this.lastAt=null;this.lastScore=null;}
  lock(img,w,h,u,v){this.clear();const x=Math.round(u*(w-1)),y=Math.round(v*(h-1)),r=this.r;if(x<r||y<r||x>=w-r||y>=h-r){this.state='LOST';return false;}const values=[];for(let j=-r;j<=r;j++)for(let i=-r;i<=r;i++)values.push(img[(y+j)*w+x+i]);const mean=values.reduce((a,b)=>a+b,0)/values.length;const variance=values.reduce((a,b)=>a+(b-mean)**2,0)/values.length;if(variance<36){this.state='LOST';return false;}
    // Reference templates at 15-degree increments, using bilinear interpolation.
    const sample=(xx,yy)=>{const ix=Math.floor(xx),iy=Math.floor(yy),fx=xx-ix,fy=yy-iy;if(ix<0||iy<0||ix+1>=w||iy+1>=h)return null;return img[iy*w+ix]*(1-fx)*(1-fy)+img[iy*w+ix+1]*fx*(1-fy)+img[(iy+1)*w+ix]*(1-fx)*fy+img[(iy+1)*w+ix+1]*fx*fy;};
    const make=(stride,angle,scale=1)=>{const offsets=[],a=[];const c=Math.cos(angle),s=Math.sin(angle);for(let j=-r;j<=r;j+=stride)for(let i=-r;i<=r;i+=stride){offsets.push(j*w+i);const p=angle===0&&scale===1?img[(y+j)*w+x+i]:sample(x+(i*c+j*s)/scale,y+(-i*s+j*c)/scale);if(p===null)return null;a.push(p);}const m=a.reduce((s,n)=>s+n,0)/a.length;let ss=0;for(let i=0;i<a.length;i++){a[i]-=m;ss+=a[i]**2;}return {offsets,a,n:Math.sqrt(ss)};};
    for(const [si,scale] of [1,0.88,1.14].entries())for(let i=0;i<24;i++){const angle=i*Math.PI/12,full=make(1,angle,scale),coarse=make(r>=12?3:2,angle,scale);this.templates.push(full&&coarse?{full,coarse,index:i,scale:si}:null);}this.template=this.templates[0];this.point={x,y};this.frameSize=[w,h];this.state='LOCKED';return true;}

  score(img,w,x,y,t){let sum=0,ss=0,dot=0;const at=y*w+x;for(let i=0;i<t.a.length;i++){const p=img[at+t.offsets[i]];sum+=p;ss+=p*p;dot+=p*t.a[i];}const variance=ss-sum*sum/t.a.length;return variance>=36*t.a.length&&t.n>0?dot/(Math.sqrt(variance)*t.n):-1;}
  searchRegion(img,w,h,cx,cy,radius,template=this.template,step=1){if(!template)return null;const r=this.r, xmin=Math.max(r,Math.floor(cx-radius)),xmax=Math.min(w-r-1,Math.ceil(cx+radius)),ymin=Math.max(r,Math.floor(cy-radius)),ymax=Math.min(h-r-1,Math.ceil(cy+radius));const shortlist=[];const add=(p)=>{let near=shortlist.findIndex(q=>Math.hypot(q.x-p.x,q.y-p.y)<=4);if(near>=0){if(shortlist[near].score>=p.score)return;shortlist.splice(near,1);}shortlist.push(p);shortlist.sort((a,b)=>b.score-a.score);if(shortlist.length>10)shortlist.pop();};
    // Exact positions on sparse samples (avoids missing narrow, fast targets).
    for(let y=ymin;y<=ymax;y+=step)for(let x=xmin;x<=xmax;x+=step){const score=this.score(img,w,x,y,template.coarse);if(score>.50&&(shortlist.length<10||score>shortlist.at(-1).score))add({x,y,score});}
    const finalists=[];for(const p of shortlist){let best={score:-1};for(let y=Math.max(r,p.y-2);y<=Math.min(h-r-1,p.y+2);y++)for(let x=Math.max(r,p.x-2);x<=Math.min(w-r-1,p.x+2);x++){const score=this.score(img,w,x,y,template.full);if(score>best.score)best={x,y,score};}finalists.push(best);}finalists.sort((a,b)=>b.score-a.score);const best=finalists[0];if(!best)return null;const second=finalists.find(p=>Math.hypot(p.x-best.x,p.y-best.y)>5);return {...best,angle:template.index,scale:template.scale,margin:best.score-(second?.score??-1)};}
  markLost(){if(this.template){this.state='LOST';this.candidate=null;this.velocity={x:0,y:0};this.lastAt=null;}}
  update(img,w,h,at=null){
    if(!this.template||this.frameSize[0]!==w||this.frameSize[1]!==h)return null;
    const recovering=this.state!=='LOCKED', last=this.point;
    const dt=Number.isFinite(at)&&Number.isFinite(this.lastAt)?Math.max(1,Math.min(250,at-this.lastAt)):33;
    const threshold=recovering?.84:.76, margin=recovering?.075:.045;
    const valid=p=>p&&p.score>=threshold&&p.margin>=margin;
    let best=null;
    const merge=p=>{
      if(!p)return;
      if(!best){best=p;return;}
      if(Math.hypot(best.x-p.x,best.y-p.y)<=5){if(p.score>best.score)best=p;return;}
      const diff=Math.abs(best.score-p.score);
      best=p.score>best.score?{...p,margin:Math.min(p.margin,diff)}:{...best,margin:Math.min(best.margin,diff)};
    };
    const idx=i=>(i+24)%24, tpl=(a,s)=>this.templates[s*24+idx(a)];
    const dx=this.velocity.x*dt/33,dy=this.velocity.y*dt/33;
    const radius=this.search+Math.min(this.search,Math.ceil(Math.hypot(dx,dy)));
    const cx=Math.max(this.r,Math.min(w-this.r-1,last.x+dx)),cy=Math.max(this.r,Math.min(h-this.r-1,last.y+dy));
    const local=(i,s)=>this.searchRegion(img,w,h,cx,cy,radius,tpl(i,s));
    const seen=new Set();
    const global=(i,s)=>{const t=tpl(i,s),key=s*24+idx(i);if(!t||seen.has(key))return null;seen.add(key);return this.searchRegion(img,w,h,w/2,h/2,Math.max(w,h),t);};
    if(!recovering){
      merge(local(this.angleIndex,this.scaleIndex));
      if(!valid(best)||best.score<.86){
        merge(local(this.angleIndex-1,this.scaleIndex));merge(local(this.angleIndex+1,this.scaleIndex));
        if(!valid(best)||best.score<.86)for(let s=0;s<3;s++)if(s!==this.scaleIndex){merge(local(this.angleIndex,s));merge(local(this.angleIndex-1,s));merge(local(this.angleIndex+1,s));}
      }
    }
    if(!recovering&&!valid(best)&&Math.hypot(cx-last.x,cy-last.y)>this.search/2){
      best=null;for(const a of [this.angleIndex,this.angleIndex-1,this.angleIndex+1])merge(this.searchRegion(img,w,h,last.x,last.y,radius,tpl(a,this.scaleIndex)));
      if(!valid(best))for(let s=0;s<3;s++)if(s!==this.scaleIndex)for(const a of [this.angleIndex,this.angleIndex-1,this.angleIndex+1])merge(this.searchRegion(img,w,h,last.x,last.y,radius,tpl(a,s)));
    }
    // Keep valid local results: the old implementation erased them merely because
    // their score was below .85. Search globally only when local tracking failed.
    if(!valid(best)){
      best=null;
      const a=this.candidate?.angle??this.angleIndex,s=this.candidate?.scale??this.scaleIndex;
      merge(global(a,s));
      if(!valid(best)||best.score<.93){
        merge(global(a-1,s));merge(global(a+1,s));
        if(!valid(best)||best.score<.86){
          // Spread the broader angle/scale search across frames; no template drift.
          for(let k=0;k<4;k++)merge(global(this.rotationCursor+k*6,s));
          this.rotationCursor=idx(this.rotationCursor+1);
          if(!valid(best))for(let j=0;j<3;j++)if(j!==s)merge(global(a,j));
        }
      }
    }
    if(!valid(best)){this.markLost();return null;}
    if(recovering){
      if(!this.candidate||Math.hypot(best.x-this.candidate.x,best.y-this.candidate.y)>Math.max(40,this.search*2)){
        this.candidate=best;this.state='RECOVERING';return null;
      }
      this.candidate=null;this.velocity={x:0,y:0};
    }else{
      this.velocity={x:(best.x-last.x)*33/dt,y:(best.y-last.y)*33/dt};
    }
    // Subpixel position from correlation peak; do not smooth away real motion.
    const full=tpl(best.angle,best.scale).full;
    const sub=(m,c,p)=>{const d=m-2*c+p;return d< -1e-6?Math.max(-.5,Math.min(.5,.5*(m-p)/d)):0;};
    const ox=best.x>this.r&&best.x<w-this.r-1?sub(this.score(img,w,best.x-1,best.y,full),best.score,this.score(img,w,best.x+1,best.y,full)):0;
    const oy=best.y>this.r&&best.y<h-this.r-1?sub(this.score(img,w,best.x,best.y-1,full),best.score,this.score(img,w,best.x,best.y+1,full)):0;
    this.point={x:best.x,y:best.y};this.angleIndex=best.angle;this.scaleIndex=best.scale;this.lastAt=at;this.lastScore=best.score;this.state='LOCKED';
    return {u:(best.x+ox)/(w-1),v:(best.y+oy)/(h-1),score:Math.min(1,best.score)};
  }

}
export function translatePose(d,origin,base){return {...d,x:origin.x+d.x-base.x,y:origin.y+d.y-base.y,xref:origin.x+d.xref-base.xref,yref:origin.y+d.yref-base.yref};}
// Circle: radial departure from the center, then one full revolution about that center.
// Figure eight keeps its crossing at the origin.
export function plannedPath(origin,type,R,n=240){
  if(type==='FIGURE8')return Array.from({length:n+1},(_,i)=>{const a=2*Math.PI*i/n;return {x:origin.x+R*Math.sin(a),y:origin.y+R*Math.sin(2*a)/2};});
  const radial=Array.from({length:21},(_,i)=>({x:origin.x+R*i/20,y:origin.y}));
  return radial.concat(Array.from({length:n},(_,i)=>{const a=2*Math.PI*(i+1)/n;return {x:origin.x+R*Math.cos(a),y:origin.y+R*Math.sin(a)};}));
}
// Offline kinematic illustration, not a motor command. Differential drive stops and
// turns at the perimeter before following the circle. R in cm, speed in m/s.
export function simulationPose(t,origin,type,R,speed,turnRate=.5){
  const omega=100*speed/R;
  if(type==='FIGURE8'){
    const a=omega*t,dx=R*omega*Math.cos(a),dy=R*omega*Math.cos(2*a),ddx=-R*omega**2*Math.sin(a),ddy=-2*R*omega**2*Math.sin(2*a);
    return {x:origin.x+R*Math.sin(a),y:origin.y+R*Math.sin(2*a)/2,v:Math.hypot(dx,dy)/100,w:(dx*ddy-dy*ddx)/(dx*dx+dy*dy)};
  }
  const radialTime=R/(100*speed),turnTime=Math.PI/(2*turnRate);
  if(t<radialTime)return {x:origin.x+100*speed*t,y:origin.y,v:speed,w:0};
  if(t<radialTime+turnTime)return {x:origin.x+R,y:origin.y,v:0,w:turnRate};
  const a=omega*(t-radialTime-turnTime);
  return {x:origin.x+R*Math.cos(a),y:origin.y+R*Math.sin(a),v:speed,w:omega};
}
