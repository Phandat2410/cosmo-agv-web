// Fixed-template normalized correlation, on a small grayscale image.
export class PointTracker {
  constructor(radius=8, search=18) { this.r=radius; this.search=search; this.clear(); }
  clear(){this.template=null;this.point=null;this.state='UNLOCKED';}
  patch(img,w,h,x,y){const r=this.r;if(x-r<0||y-r<0||x+r>=w||y+r>=h)return null;const a=[];let sum=0;for(let j=-r;j<=r;j++)for(let i=-r;i<=r;i++){const n=img[(y+j)*w+x+i];a.push(n);sum+=n;}const mean=sum/a.length;let ss=0;for(let i=0;i<a.length;i++){a[i]-=mean;ss+=a[i]*a[i];}return ss/a.length>=36?{a,n:Math.sqrt(ss)}:null;}
  lock(img,w,h,u,v){this.clear();const x=Math.round(u*(w-1)),y=Math.round(v*(h-1));const t=this.patch(img,w,h,x,y);if(!t){this.state='LOST';return false;}this.template=t;this.point={x,y};this.state='LOCKED';return true;}
  update(img,w,h){if(this.state!=='LOCKED')return null;let best=-1, pos=null;const {x,y}=this.point;const scores=[];for(let j=-this.search;j<=this.search;j++)for(let i=-this.search;i<=this.search;i++){const p=this.patch(img,w,h,x+i,y+j);if(!p)continue;let dot=0;for(let k=0;k<p.a.length;k++)dot+=p.a[k]*this.template.a[k];const score=dot/(p.n*this.template.n);scores.push({x:x+i,y:y+j,score});if(score>best){best=score;pos={x:x+i,y:y+j};}}const second=pos?Math.max(-1,...scores.filter(p=>Math.hypot(p.x-pos.x,p.y-pos.y)>5).map(p=>p.score)):1;if(!pos||best<.78||best-second<.045){this.state='LOST';return null;}this.point=pos;return {u:pos.x/(w-1),v:pos.y/(h-1),score:best};}
}
export function translatePose(d,origin,base){return {...d,x:origin.x+d.x-base.x,y:origin.y+d.y-base.y,xref:origin.x+d.xref-base.xref,yref:origin.y+d.yref-base.yref};}
