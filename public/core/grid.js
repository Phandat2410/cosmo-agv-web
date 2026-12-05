// Near-overhead automatic grout lattice estimator. Tile size is configurable.
// Missing grout segments are inferred from a repeated lattice, not measured.
export function detectGrid(gray,w,h){
  function axis(vertical){const n=vertical?w:h,m=vertical?h:w;let best=null;
    // Dark narrow grout response; accumulate long lines at small camera tilt.
    for(let s=-.48;s<=.481;s+=.02){const profile=new Float64Array(n);const counts=new Uint16Array(n);
      for(let j=4;j<m-4;j++){for(let i=3;i<n-3;i++){const k=Math.round(i-s*(j-(m-1)/2));if(k<0||k>=n)continue;const p=vertical?j*w+i:i*w+j, step=vertical?1:w;const contrast=Math.max(0,Math.min(gray[p-2*step],gray[p+2*step])-gray[p]);profile[k]+=Math.min(35,contrast);counts[k]++;}}
      for(let i=0;i<n;i++)profile[i]/=counts[i]||1;
      const lo=Math.ceil(n*.12),hi=Math.floor(n*.88);const avg=profile.slice(lo,hi).reduce((a,b)=>a+b,0)/(hi-lo);const peaks=[];
      for(let i=lo+2;i<hi-2;i++)if(profile[i]>=profile[i-1]&&profile[i]>=profile[i+1]&&profile[i]>=profile[i-2]&&profile[i]>=profile[i+2]&&profile[i]>avg*1.22+.18)peaks.push(i);
      for(let d=10;d<=Math.min(100,(hi-lo)/2.9);d+=.5){for(const phase of peaks){let hits=0,strength=0,miss=0;const positions=[];for(let x=phase-Math.floor((phase-lo)/d)*d;x<hi;x+=d){if(x<lo)continue;let peak=null;for(const k of peaks)if(Math.abs(k-x)<=Math.min(2.2,d*.10)&&(!peak||profile[k]>profile[peak]))peak=k;if(peak!==null){hits++;strength+=profile[peak]-avg;positions.push([Math.round((x-phase)/d),peak]);}else miss++;}if(hits<3||hits/(hits+miss)<.55)continue;const score=(strength/(hits+miss))*Math.sqrt(hits)*(hits/(hits+miss));if(!best||score>best.score){const mx=positions.reduce((a,p)=>a+p[0],0)/hits,my=positions.reduce((a,p)=>a+p[1],0)/hits;const den=positions.reduce((a,p)=>a+(p[0]-mx)**2,0);const spacing=positions.reduce((a,p)=>a+(p[0]-mx)*(p[1]-my),0)/den;const offset=my-spacing*mx;best={spacing,offset:offset+Math.round((n/2-offset)/spacing)*spacing,slope:s,score,hits,expected:hits+miss};}}}
    }return best;}
  const x=axis(true),y=axis(false);if(!x||!y||x.score<.5||y.score<.5||x.spacing/y.spacing<.75||x.spacing/y.spacing>1.33||Math.abs(x.slope+y.slope)>.16)return null;
  // Convert the fitted affine lattice into normalized-image corners of one reference tile.
  const sx=x.slope,sy=y.slope,den=1-sx*sy;const point=(i,j)=>{const a=x.offset+i*x.spacing-sx*(h-1)/2,b=y.offset+j*y.spacing-sy*(w-1)/2;return {u:(a+sx*b)/den/(w-1),v:(b+sy*a)/den/(h-1)};};
  return {corners:[point(0,0),point(1,0),point(1,1),point(0,1)],cols:1,rows:1,x,y};
}
export const snapGrid=(p,tile=50)=>({x:Math.round(p.x/tile)*tile,y:Math.round(p.y/tile)*tile});
export const project=(H,x,y)=>{const d=H[6]*x+H[7]*y+H[8];return Math.abs(d)>1e-10?{x:(H[0]*x+H[1]*y+H[2])/d,y:(H[3]*x+H[4]*y+H[5])/d}:null;};

// H maps floor coordinates (cm, y downward) to normalized raw camera pixels.
// Rebase to the grout intersection nearest the image center; keep a centered 16:9 view.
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
  const halfW=Math.max(...pts.map(p=>Math.max(Math.abs(p.x),Math.abs(p.y)*16/9))),halfH=halfW*9/16;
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
