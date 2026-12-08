// Robust automatic grout lattice estimator for near-overhead webcam views.
// The detector searches small camera rotations, estimates the tile period on
// both axes, then rebases the metric frame to the grout intersection nearest
// the optical center.

function smoothProfile(profile, passes=2){
  let a=Float64Array.from(profile);
  for(let t=0;t<passes;t++){
    const b=new Float64Array(a.length);
    for(let i=0;i<a.length;i++){
      const p=a[Math.max(0,i-1)],c=a[i],n=a[Math.min(a.length-1,i+1)];
      b[i]=(p+2*c+n)/4;
    }
    a=b;
  }
  return a;
}

function stats(profile, lo=0, hi=profile.length){
  let s=0,s2=0,n=Math.max(1,hi-lo);
  for(let i=lo;i<hi;i++){const v=profile[i];s+=v;s2+=v*v;}
  const mean=s/n, variance=Math.max(1e-9,s2/n-mean*mean);
  return {mean,std:Math.sqrt(variance)};
}

function autocorrelation(profile, mean, minSpacing, maxSpacing){
  let best={score:-Infinity,spacing:0};
  for(let d=Math.max(8,Math.floor(minSpacing));d<=Math.floor(maxSpacing);d++){
    let score=0, hits=0;
    for(let i=0;i<profile.length-d;i++){
      const a=profile[i]-mean,b=profile[i+d]-mean;
      if(a>0||b>0){score+=a*b;hits++;}
    }
    if(hits<8)continue;
    score/=hits;
    if(score>best.score)best={score,spacing:d};
  }
  return best.spacing?best:null;
}

function fitPeriodicAxis(profile, minSpacing, maxSpacing){
  const sm=smoothProfile(profile,2);
  const lo=Math.ceil(sm.length*0.08), hi=Math.floor(sm.length*0.92);
  const {mean,std}=stats(sm,lo,hi);
  if(std<0.02)return null;
  const peaks=[];
  const peakThresh=mean+std*0.45;
  for(let i=lo+1;i<hi-1;i++){
    if(sm[i]>=sm[i-1]&&sm[i]>=sm[i+1]&&sm[i]>peakThresh)peaks.push(i);
  }
  if(peaks.length<3)return null;
  const ac=autocorrelation(sm.slice(lo,hi),mean,minSpacing,maxSpacing);
  if(!ac)return null;
  let spacing=ac.spacing;
  const diffs=[];
  for(let i=1;i<peaks.length;i++){
    const d=peaks[i]-peaks[i-1];
    if(Math.abs(d-spacing)<=Math.max(3,spacing*0.18))diffs.push(d);
  }
  if(diffs.length)spacing=diffs.reduce((a,b)=>a+b,0)/diffs.length;
  let best=null;
  const phaseSteps=Math.max(12,Math.round(spacing*2));
  for(let step=0;step<phaseSteps;step++){
    const phase=step*spacing/phaseSteps;
    const positions=[];
    let strength=0, count=0, miss=0;
    for(let x=phase-Math.floor((phase-lo)/spacing)*spacing;x<hi+spacing;x+=spacing){
      if(x<lo-spacing||x>hi+spacing)continue;
      let peak=null, peakVal=-Infinity;
      const window=Math.max(2,spacing*0.16);
      for(const k of peaks){
        if(Math.abs(k-x)<=window && sm[k]>peakVal){peak=k;peakVal=sm[k];}
      }
      if(peak!==null){
        const idx=Math.round((peak-phase)/spacing);
        positions.push([idx,peak]);
        strength+=peakVal-mean;
        count++;
      }else if(x>=lo&&x<=hi)miss++;
    }
    if(count<3)continue;
    const mx=positions.reduce((a,p)=>a+p[0],0)/count;
    const my=positions.reduce((a,p)=>a+p[1],0)/count;
    const den=positions.reduce((a,p)=>a+(p[0]-mx)**2,0);
    if(den<1e-6)continue;
    const refinedSpacing=positions.reduce((a,p)=>a+(p[0]-mx)*(p[1]-my),0)/den;
    if(refinedSpacing<minSpacing||refinedSpacing>maxSpacing)continue;
    const offset=my-refinedSpacing*mx;
    const hitRatio=count/Math.max(count+miss,1);
    const score=(strength/count)*Math.sqrt(count)*hitRatio;
    if(!best||score>best.score)best={spacing:refinedSpacing,offset,score,hits:count,expected:count+miss};
  }
  if(!best)return null;
  const center=(profile.length-1)/2;
  best.offset += Math.round((center-best.offset)/best.spacing)*best.spacing;
  return best;
}

function buildResponse(gray,w,h){
  const out=new Float32Array(w*h);
  for(let y=2;y<h-2;y++){
    for(let x=2;x<w-2;x++){
      const p=y*w+x;
      const c=gray[p];
      const avg=(gray[p-1]+gray[p+1]+gray[p-w]+gray[p+w]+gray[p-2]+gray[p+2]+gray[p-2*w]+gray[p+2*w])/8;
      const dark=Math.max(0,avg-c);
      const gx=Math.abs(gray[p+1]-gray[p-1]) + Math.abs(gray[p+2]-gray[p-2])*0.5;
      const gy=Math.abs(gray[p+w]-gray[p-w]) + Math.abs(gray[p+2*w]-gray[p-2*w])*0.5;
      out[p]=Math.max(0,dark*0.8 + Math.min(40,(gx+gy)*0.2));
    }
  }
  return out;
}

export function detectGrid(gray,w,h){
  const response=buildResponse(gray,w,h);
  const cx=(w-1)/2, cy=(h-1)/2;
  const minSpacing=Math.max(10,Math.min(w,h)*0.06);
  const maxSpacing=Math.min(110,Math.min(w,h)*0.42);
  let best=null;
  for(let deg=-18;deg<=18;deg+=1){
    const a=deg*Math.PI/180, ca=Math.cos(a), sa=Math.sin(a);
    const xProf=new Float64Array(w), yProf=new Float64Array(h);
    const xCnt=new Uint16Array(w), yCnt=new Uint16Array(h);
    for(let y=2;y<h-2;y+=1){
      for(let x=2;x<w-2;x+=1){
        const v=response[y*w+x];
        if(v<=0.01)continue;
        const xr=(x-cx)*ca + (y-cy)*sa + cx;
        const yr=-(x-cx)*sa + (y-cy)*ca + cy;
        const xi=Math.round(xr), yi=Math.round(yr);
        if(xi>=0&&xi<w){xProf[xi]+=v; xCnt[xi]++;}
        if(yi>=0&&yi<h){yProf[yi]+=v; yCnt[yi]++;}
      }
    }
    for(let i=0;i<w;i++)xProf[i]/=xCnt[i]||1;
    for(let i=0;i<h;i++)yProf[i]/=yCnt[i]||1;
    const fx=fitPeriodicAxis(xProf,minSpacing,Math.min(maxSpacing,w*0.45));
    const fy=fitPeriodicAxis(yProf,minSpacing,Math.min(maxSpacing,h*0.75));
    if(!fx||!fy)continue;
    const ratio=fx.spacing/fy.spacing;
    if(ratio<0.72||ratio>1.38)continue;
    const balance=Math.exp(-Math.abs(Math.log(ratio))*2.2);
    const score=(fx.score+fy.score)*balance;
    if(!best||score>best.score)best={angle:a,score,x:fx,y:fy};
  }
  if(!best||best.x.score<0.35||best.y.score<0.35)return null;
  const sx=-Math.tan(best.angle), sy=Math.tan(best.angle), den=1-sx*sy;
  const point=(i,j)=>{
    const a=best.x.offset+i*best.x.spacing-sx*(h-1)/2;
    const b=best.y.offset+j*best.y.spacing-sy*(w-1)/2;
    return {u:(a+sx*b)/den/(w-1),v:(b+sy*a)/den/(h-1)};
  };
  return {corners:[point(0,0),point(1,0),point(1,1),point(0,1)],cols:1,rows:1,x:{...best.x,slope:sx},y:{...best.y,slope:sy},angle:best.angle,confidence:best.score};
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
  const left=-Math.min(...pts.map(p=>p.x)), right=Math.max(...pts.map(p=>p.x));
  const top=-Math.min(...pts.map(p=>p.y)), bottom=Math.max(...pts.map(p=>p.y));
  let halfW=Math.max(tile,Math.min(left,right));
  let halfH=Math.max(tile*9/16,Math.min(top,bottom));
  const fitH=Math.min(halfH,halfW*9/16), fitW=Math.min(halfW,fitH*16/9);
  halfW=fitW; halfH=fitW*9/16;
  if(halfW<tile||halfW>tile*60||halfH<tile/2)return null;
  const bounds={xMin:-halfW,xMax:halfW,yMin:-halfH,yMax:halfH};
  const corners=[[-halfW,-halfH],[halfW,-halfH],[halfW,halfH],[-halfW,halfH]].map(([x,y])=>project(T,x,y));
  if(corners.some(p=>!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)))return null;
  const forwardDs=[[-halfW,-halfH],[halfW,-halfH],[halfW,halfH],[-halfW,halfH]].map(([x,y])=>T[6]*x+T[7]*y+T[8]);
  if(forwardDs.some(d=>Math.abs(d)<1e-10||Math.sign(d)!==Math.sign(forwardDs[0])))return null;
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
