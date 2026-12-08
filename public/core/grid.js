// Grout-specific directional dark ridges, not generic image gradients.
// Coordinates in pixels. Central floor region suppresses furniture near edges.
function ridge(gray,w,h,vertical){
  const a=new Float32Array(w*h),d=vertical?1:w;
  for(let y=5;y<h-5;y++)for(let x=5;x<w-5;x++){
    const i=y*w+x,c=gray[i];
    const l=(gray[i-3*d]+gray[i-5*d])/2,r=(gray[i+3*d]+gray[i+5*d])/2;
    a[i]=Math.min(14,Math.max(0,Math.min(l,r)-c));
  }
  return a;
}
function family(gray,w,h,vertical){
  const resp=ridge(gray,w,h,vertical),n=vertical?w:h,m=vertical?h:w,center=(m-1)/2;
  const lo=Math.ceil(n*(vertical?.15:.08)),hi=Math.floor(n*(vertical?.76:.94));
  const from=Math.ceil(m*(vertical?.13:.16)),to=Math.floor(m*(vertical?.92:.78));
  const minD=Math.max(10,Math.min(w,h)*.065),maxD=Math.min(n/2.4,Math.min(w,h)*.42);
  const candidates=[];
  for(let si=-25;si<=25;si++){
    const slope=si*.02, sum=new Float64Array(n),cnt=new Uint32Array(n);
    for(let j=from;j<to;j++)for(let i=lo;i<hi;i++){
      const k=Math.round(i-slope*(j-center));if(k<0||k>=n)continue;
      sum[k]+=resp[vertical?j*w+i:i*w+j];cnt[k]++;
    }
    const p=Float64Array.from(sum,(v,i)=>v/(cnt[i]||1));
    const f=Float64Array.from(p,(v,i)=>((p[i-1]??v)+2*v+(p[i+1]??v))/4);
    const peaks=[];
    for(let i=lo+4;i<hi-4;i++){
      if(f[i]<.16||f[i]<f[i-1]||f[i]<=f[i+1])continue;
      const bg=Math.max(Math.min(...f.slice(i-5,i)),Math.min(...f.slice(i+1,i+6)));
      const weight=f[i]-bg;if(weight<.10)continue;
      const den=f[i-1]-2*f[i]+f[i+1];const sub=den<0?Math.max(-.5,Math.min(.5,.5*(f[i-1]-f[i+1])/den)):0;
      peaks.push({x:i+sub,w:weight});
    }
    peaks.sort((a,b)=>b.w-a.w);const distinct=[];
    for(const a of peaks)if(!distinct.some(b=>Math.abs(a.x-b.x)<6))distinct.push(a);
    const strong=distinct.slice(0,24);if(strong.length<3)continue;
    let best=null;
    for(let a=0;a<strong.length;a++)for(let b=a+1;b<strong.length;b++){
      const delta=Math.abs(strong[a].x-strong[b].x);
      for(let k=1;k<=Math.min(8,Math.floor(delta/minD));k++){
        const d=delta/k;if(d<minD||d>maxD)continue;
        const phase=strong[a].x,tol=Math.max(1.8,Math.min(4,d*.095));
        const first=Math.ceil((lo+4-phase)/d),last=Math.floor((hi-4-phase)/d),expected=last-first+1;
        if(expected<3)continue;
        const hits=[];
        for(let z=first;z<=last;z++){
          const x=phase+z*d;let hit=null;
          for(const p of strong){const err=Math.abs(p.x-x);if(err<=tol){const score=p.w*(1-.35*err/tol);if(!hit||score>hit.score)hit={...p,z,score};}}
          if(hit)hits.push(hit);
        }
        if(hits.length<3||hits.length/expected<.64)continue;
        // Require actual adjacent observed grout lines, not only multiples of a tiny period.
        let adj=0;for(let z=1;z<hits.length;z++)if(hits[z].z-hits[z-1].z===1)adj++;
        if(adj<2)continue;
        const total=hits.reduce((a,b)=>a+b.score,0),coverage=hits.length/expected;
        const score=total/Math.sqrt(expected)*coverage**1.8;
        if(!best||score>best.score){
          const mx=hits.reduce((a,b)=>a+b.z,0)/hits.length,my=hits.reduce((a,b)=>a+b.x,0)/hits.length;
          const spacing=hits.reduce((a,b)=>a+(b.z-mx)*(b.x-my),0)/hits.reduce((a,b)=>a+(b.z-mx)**2,0);
          if(!Number.isFinite(spacing)||spacing<minD||spacing>maxD)continue;
          let offset=my-mx*spacing;offset+=Math.round(((n-1)/2-offset)/spacing)*spacing;
          best={spacing,offset,score,slope,hits:hits.length,expected,coverage,observations:hits.map(p=>p.x)};
        }
      }
    }
    if(best)candidates.push(best);
  }
  return candidates.sort((a,b)=>b.score-a.score).slice(0,22);
}
// Refine each observed grout line on separate image strips. Fit only long,
// coherent ridges; do not infer perspective from a single square.
function refineLines(gray,w,h,vertical,fit){
  const resp=ridge(gray,w,h,vertical),n=vertical?w:h,m=vertical?h:w,center=(m-1)/2;
  const lo=Math.ceil(n*(vertical?.18:.09)),hi=Math.floor(n*(vertical?.72:.92));
  const from=Math.ceil(m*(vertical?.14:.20)),to=Math.floor(m*(vertical?.90:.70));
  const d=fit.spacing, lines=[];
  for(let k=Math.ceil((lo-fit.offset)/d);k<=Math.floor((hi-fit.offset)/d);k++){
    const off=fit.offset+k*d, samples=[];
    for(let b=0;b<9;b++){
      const j0=Math.floor(from+(to-from)*b/9),j1=Math.floor(from+(to-from)*(b+1)/9),jm=(j0+j1-1)/2-center;
      const r=Math.min(9,Math.max(3,Math.round(d*.20))),profile=[];
      for(let s=-r;s<=r;s++){
        let sum=0,count=0;
        for(let j=j0;j<j1;j++){const i=Math.round(off+fit.slope*(j-center)+s);if(i<5||i>=n-5)continue;sum+=resp[vertical?j*w+i:i*w+j];count++;}
        profile.push(sum/Math.max(1,count));
      }
      let idx=1;for(let i=2;i<profile.length-1;i++)if(profile[i]>profile[idx])idx=i;
      const weight=profile[idx]-Math.min(...profile);if(weight<.20||profile[idx]<.35||profile[idx]<profile[0]||profile[idx]<profile.at(-1))continue;
      const den=profile[idx-1]-2*profile[idx]+profile[idx+1];const sub=den<0?Math.max(-.5,Math.min(.5,.5*(profile[idx-1]-profile[idx+1])/den)):0;
      samples.push({j:jm,i:off+fit.slope*jm+idx-r+sub,w:Math.min(4,weight)});
    }
    let best=null;
    for(let a=0;a<samples.length;a++)for(let b=a+1;b<samples.length;b++){
      const p=samples[a],q=samples[b];if(Math.abs(q.j-p.j)<(to-from)*.24)continue;
      const slope=(q.i-p.i)/(q.j-p.j);if(Math.abs(slope-fit.slope)>.12)continue;
      const offset=p.i-slope*p.j;
      const hits=samples.filter(s=>Math.abs(s.i-offset-slope*s.j)<2.0);
      if(hits.length<4||hits.at(-1).j-hits[0].j<(to-from)*.38)continue;
      const score=hits.reduce((a,s)=>a+s.w,0);if(!best||score>best.score)best={hits,score};
    }
    if(!best)continue;
    const hs=best.hits,mj=hs.reduce((a,b)=>a+b.j,0)/hs.length,mi=hs.reduce((a,b)=>a+b.i,0)/hs.length;
    const slope=hs.reduce((a,b)=>a+(b.j-mj)*(b.i-mi),0)/hs.reduce((a,b)=>a+(b.j-mj)**2,0),offset=mi-slope*mj;
    if(Math.abs(offset-off)>d*.15||!Number.isFinite(slope))continue;
    lines.push({k,slope,offset});
  }
  return lines;
}
function leastSquares(rows,values){
  const n=rows[0].length,A=Array.from({length:n},()=>Array(n+1).fill(0));
  rows.forEach((r,i)=>{for(let a=0;a<n;a++){for(let b=0;b<n;b++)A[a][b]+=r[a]*r[b];A[a][n]+=r[a]*values[i];}});
  for(let a=0;a<n;a++){
    let k=a;for(let b=a+1;b<n;b++)if(Math.abs(A[b][a])>Math.abs(A[k][a]))k=b;
    [A[a],A[k]]=[A[k],A[a]];const p=A[a][a];if(Math.abs(p)<1e-10)return null;
    for(let j=a;j<=n;j++)A[a][j]/=p;
    for(let b=0;b<n;b++)if(b!==a){const v=A[b][a];for(let j=a;j<=n;j++)A[b][j]-=v*A[a][j];}
  }
  return A.map(r=>r[n]);
}
function refineProjective(gray,w,h,x,y){
  const xs=refineLines(gray,w,h,true,x),ys=refineLines(gray,w,h,false,y);
  if(xs.length<4||ys.length<4)return null;
  const points=[];
  for(const a of xs)for(const b of ys){const ax=a.offset-a.slope*(h-1)/2,by=b.offset-b.slope*(w-1)/2,den=1-a.slope*b.slope;const u=(ax+a.slope*by)/den,v=(by+b.slope*ax)/den;if(u<0||u>w-1||v<0||v>h-1)continue;points.push({i:a.k,j:b.k,u:u/(w-1),v:v/(h-1)});}
  if(points.length<16)return null;
  const fit=pts=>{const rows=[],values=[];for(const {i,j,u,v} of pts){rows.push([i,j,1,0,0,0,-u*i,-u*j],[0,0,0,i,j,1,-v*i,-v*j]);values.push(u,v);}const a=leastSquares(rows,values);return a&&[...a,1];};
  let H=fit(points);if(!H)return null;
  const error=(p,M)=>{const q=project(M,p.i,p.j);return q?Math.hypot((q.x-p.u)*(w-1),(q.y-p.v)*(h-1)):Infinity;};
  const inliers=points.filter(p=>error(p,H)<2.8);if(inliers.length<points.length*.78||inliers.length<16)return null;
  H=fit(inliers);if(!H)return null;
  const rms=Math.sqrt(inliers.reduce((s,p)=>s+error(p,H)**2,0)/inliers.length);if(rms>1.6)return null;
  // Perspective correction must be modest and consistent with original scale.
  if(Math.abs(H[6])>.035||Math.abs(H[7])>.035)return null;
  const corners=[[0,0],[1,0],[1,1],[0,1]].map(([i,j])=>project(H,i,j));if(corners.some(p=>!p))return null;
  const length=(a,b)=>Math.hypot((a.x-b.x)*(w-1),(a.y-b.y)*(h-1));
  if(Math.abs(length(corners[0],corners[1])/x.spacing-1)>.13||Math.abs(length(corners[0],corners[3])/y.spacing-1)>.13)return null;
  return {corners:corners.map(p=>({u:p.x,v:p.y})),rms,lines:[xs.length,ys.length]};
}

export function detectGrid(gray,w,h){
  if(!gray||gray.length!==w*h||w<80||h<60)return null;
  const xs=family(gray,w,h,true),ys=family(gray,w,h,false);let best=null;
  for(const x of xs)for(const y of ys){
    const ratio=x.spacing/y.spacing;
    if(ratio<.79||ratio>1.27||Math.abs(x.slope+y.slope)>.19)continue;
    const score=Math.sqrt(x.score*y.score)*Math.exp(-5*Math.abs(Math.log(ratio))-5*Math.abs(x.slope+y.slope));
    if(!best||score>best.score)best={x,y,score};
  }
  if(!best||best.score<.40||best.x.score<.30||best.y.score<.30)return null;
  const {x,y}=best,sx=x.slope,sy=y.slope,den=1-sx*sy;
  const point=(i,j)=>{const a=x.offset+i*x.spacing-sx*(h-1)/2,b=y.offset+j*y.spacing-sy*(w-1)/2;return {u:(a+sx*b)/den/(w-1),v:(b+sy*a)/den/(h-1)};};
  const refined=refineProjective(gray,w,h,x,y);
  return {corners:refined?.corners??[point(0,0),point(1,0),point(1,1),point(0,1)],refined:!!refined,fit:refined,cols:1,rows:1,x,y,angle:(Math.atan(sy)-Math.atan(sx))/2,confidence:best.score};
}
export const snapGrid=(p,tile=50)=>({x:Math.round(p.x/tile)*tile,y:Math.round(p.y/tile)*tile});
export const project=(H,x,y)=>{const d=H[6]*x+H[7]*y+H[8];return Math.abs(d)>1e-10?{x:(H[0]*x+H[1]*y+H[2])/d,y:(H[3]*x+H[4]*y+H[5])/d}:null;};

// H maps floor coordinates (cm, y downward) to normalized raw camera pixels.
// Rebase to the grout intersection nearest the image center; keep an inscribed
// centered 16:9 view to avoid padded borders around the warped webcam image.
export function centeredGrid(H, inv, tile=50) {
  if(!Number.isFinite(tile)||tile<5||tile>200)return null;
  const center=project(inv,.5,.5);
  if(!center || !Number.isFinite(center.x)||!Number.isFinite(center.y))return null;
  const o=snapGrid(center,tile), raw=project(H,o.x,o.y);
  if(!raw||raw.x<0||raw.x>1||raw.y<0||raw.y>1)return null;
  const T=[H[0],H[1],H[2]+H[0]*o.x+H[1]*o.y,H[3],H[4],H[5]+H[3]*o.x+H[4]*o.y,H[6],H[7],H[8]+H[6]*o.x+H[7]*o.y];
  const I=[inv[0]-o.x*inv[6],inv[1]-o.x*inv[7],inv[2]-o.x*inv[8],inv[3]-o.y*inv[6],inv[4]-o.y*inv[7],inv[5]-o.y*inv[8],inv[6],inv[7],inv[8]];
  const rawCorners=[[0,0],[1,0],[1,1],[0,1]];
  const ds=rawCorners.map(([u,v])=>inv[6]*u+inv[7]*v+inv[8]);
  if(ds.some(d=>!Number.isFinite(d)||Math.abs(d)<1e-10||Math.sign(d)!==Math.sign(ds[0])))return null;
  const pts=rawCorners.map(([u,v])=>project(I,u,v));
  if(pts.some(p=>!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)))return null;
  // Largest centered 16:9 rectangle entirely inside the source quadrilateral.
  // Bounding-box extrema alone are not sufficient when camera is rotated.
  const cornersAt=halfW=>{const halfH=halfW*9/16;return [[-halfW,-halfH],[halfW,-halfH],[halfW,halfH],[-halfW,halfH]].map(([x,y])=>project(T,x,y));};
  const valid=halfW=>{const h=halfW*9/16;const ds=[[-halfW,-h],[halfW,-h],[halfW,h],[-halfW,h]].map(([x,y])=>T[6]*x+T[7]*y+T[8]);return ds.every(d=>Math.abs(d)>1e-10&&Math.sign(d)===Math.sign(T[8]))&&cornersAt(halfW).every(p=>p&&p.x>=.002&&p.x<=.998&&p.y>=.002&&p.y<=.998);};
  if(!valid(0))return null;
  let lo=0,hi=Math.max(...pts.map(p=>Math.abs(p.x)),...pts.map(p=>Math.abs(p.y)*16/9));
  for(let i=0;i<45;i++){const mid=(lo+hi)/2;if(valid(mid))lo=mid;else hi=mid;}
  const halfW=lo,halfH=lo*9/16;
  if(halfW<tile||halfW>tile*60||halfH<tile/2)return null;
  const bounds={xMin:-halfW,xMax:halfW,yMin:-halfH,yMax:halfH};
  const corners=cornersAt(halfW);
  return {H:T,inverse:I,bounds,coverage:pts,corners:corners.map(p=>({u:p.x,v:p.y}))};
}
export function previewToRaw(u,v,H,bounds){
  if(!H)return {u,v};
  const p=project(H,bounds.xMin+u*(bounds.xMax-bounds.xMin),-bounds.yMax+v*(bounds.yMax-bounds.yMin));
  return p&&p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1?{u:p.x,v:p.y}:null;
}
export function rawToPreview(u,v,inv,bounds){
  if(!inv)return {u,v};
  const p=project(inv,u,v);return p?{u:(p.x-bounds.xMin)/(bounds.xMax-bounds.xMin),v:(p.y+bounds.yMax)/(bounds.yMax-bounds.yMin)}:null;
}

// Counts include partially visible tiles at the outer edges; use the raw camera
// footprint, not the padded 16:9 rectified canvas. Interior occlusions are inferred.
export function gridExtent(coverage,tile){
  const xs=coverage.map(p=>p.x/tile),ys=coverage.map(p=>p.y/tile);
  const range=a=>({first:Math.floor(Math.min(...a)+1e-9),last:Math.ceil(Math.max(...a)-1e-9)});
  const x=range(xs),y=range(ys);return {cols:x.last-x.first,rows:y.last-y.first,x,y};
}
