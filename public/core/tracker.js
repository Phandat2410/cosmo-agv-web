// Drop-in PointTracker API for V2.1. Grayscale Uint8Array, normalized points.
// Local velocity prediction + full-frame coarse search; immutable anchor prevents drift.
export class PointTracker {
  constructor(radius=8,search=18){this.r=radius;this.search=search;this.clear();}
  clear(){this.template=null;this.point=null;this.state='UNLOCKED';this.vx=0;this.vy=0;this.misses=0;this.candidate=null;this.frameSize=null;this.score=0;}
  lock(img,w,h,u,v){this.clear();if(!this.valid(img,w,h)||!Number.isFinite(u)||!Number.isFinite(v))return false;const x=Math.round(u*(w-1)),y=Math.round(v*(h-1)),a=this.extract(img,w,h,x,y);if(!a||a.variance<36){this.state='LOST';return false;}this.template=a;this.point={x,y};this.frameSize=[w,h];this.state='LOCKED';return true;}
  markLost(){if(this.template){this.state="LOST";this.vx=this.vy=0;this.candidate=null;}}
  valid(img,w,h){return Number.isInteger(w)&&Number.isInteger(h)&&w>2*this.r&&h>2*this.r&&img?.length===w*h;}
  extract(img,w,h,x,y){const r=this.r;if(x-r<0||y-r<0||x+r>=w||y+r>=h)return null;const n=(2*r+1)**2,a=new Float32Array(n);let k=0,sum=0,ss=0;for(let j=-r;j<=r;j++)for(let i=-r;i<=r;i++){const p=img[(y+j)*w+x+i];a[k++]=p;sum+=p;ss+=p*p;}const mean=sum/n,variance=ss/n-mean*mean;if(variance<1)return null;for(let i=0;i<n;i++)a[i]-=mean;return {a,norm:Math.sqrt(variance*n),variance};}
  corr(img,w,h,x,y,step=1){const r=this.r;if(x-r<0||y-r<0||x+r>=w||y+r>=h)return -1;const t=this.template.a,n=2*r+1;let sum=0,ss=0,dot=0,ts=0,tt=0,count=0;for(let j=-r;j<=r;j+=step){let row=(y+j)*w+x;for(let i=-r;i<=r;i+=step){const p=img[row+i],q=t[(j+r)*n+i+r];sum+=p;ss+=p*p;dot+=p*q;ts+=q;tt+=q*q;count++;}}const pv=ss-sum*sum/count,tv=tt-ts*ts/count;if(pv/count<25||tv<1)return -1;return (dot-sum*ts/count)/Math.sqrt(pv*tv);}
  searchBox(img,w,h,x0,y0,x1,y1,stride,sample){let peaks=[];const r=this.r;for(let y=Math.max(r,Math.floor(y0));y<=Math.min(h-r-1,Math.ceil(y1));y+=stride){for(let x=Math.max(r,Math.floor(x0));x<=Math.min(w-r-1,Math.ceil(x1));x+=stride){const score=this.corr(img,w,h,x,y,sample);if(score<.42)continue;const near=peaks.findIndex(p=>Math.hypot(p.x-x,p.y-y)<=r/2);if(near>=0){if(score>peaks[near].score)peaks[near]={x,y,score};}else peaks.push({x,y,score});peaks.sort((a,b)=>b.score-a.score);if(peaks.length>16)peaks.pop();}}return peaks;}
  refine(img,w,h,peaks,radius){let out=[];for(const p of peaks){let best={...p,score:-1};for(let y=p.y-radius;y<=p.y+radius;y++)for(let x=p.x-radius;x<=p.x+radius;x++){const score=this.corr(img,w,h,x,y);if(score>best.score)best={x,y,score};}const near=out.findIndex(q=>Math.hypot(q.x-best.x,q.y-best.y)<=this.r);if(near<0)out.push(best);else if(best.score>out[near].score)out[near]=best;}return out.sort((a,b)=>b.score-a.score);}
  update(img,w,h){if(!this.template||!this.valid(img,w,h))return null;if(w!==this.frameSize[0]||h!==this.frameSize[1]){this.clear();return null;}const wasLocked=this.state==='LOCKED';let found=[];if(wasLocked){const px=this.point.x+this.vx,py=this.point.y+this.vy,r=Math.min(Math.max(this.search,Math.ceil(Math.hypot(this.vx,this.vy)*1.7+12)),Math.max(w,h));found=this.refine(img,w,h,this.searchBox(img,w,h,px-r,py-r,px+r,py+r,1,2),1);}
    let best=found[0],margin=best?best.score-(found[1]?.score??-1):0;
    if(!best||best.score<.82||margin<.07||!wasLocked){ // global fallback: stride 1 avoids skipping fine-texture matches
      found=this.refine(img,w,h,this.searchBox(img,w,h,0,0,w-1,h-1,1,2),1);best=found[0];margin=best?best.score-(found[1]?.score??-1):0;
    }
    if(!best||best.score<(wasLocked?.82:.88)||margin<(wasLocked?.07:.10)){this.state='LOST';this.misses++;this.candidate=null;this.vx=this.vy=0;return null;}
    if(!wasLocked){const old=this.candidate;this.candidate={...best};if(!old||Math.hypot(best.x-old.x,best.y-old.y)>Math.max(this.search*3,Math.min(w,h)*.28)){this.state='REACQUIRING';return null;}}
    const dx=best.x-this.point.x,dy=best.y-this.point.y;this.vx=wasLocked?.4*this.vx+.6*dx:0;this.vy=wasLocked?.4*this.vy+.6*dy:0;this.point={x:best.x,y:best.y};this.state='LOCKED';this.misses=0;this.candidate=null;this.score=best.score;return {u:best.x/(w-1),v:best.y/(h-1),score:best.score,reacquired:!wasLocked};
  }
}
export function translatePose(d,origin,base){return {...d,x:origin.x+d.x-base.x,y:origin.y+d.y-base.y,xref:origin.x+d.xref-base.xref,yref:origin.y+d.yref-base.yref};}
