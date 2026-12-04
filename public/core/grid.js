// Near-overhead automatic grout lattice estimator. 50 cm per adjacent line.
// Manual projective calibration remains available if lines are obscured or distorted.
export function detectGrid(gray,w,h){
  function axis(vertical){const n=vertical?w:h,m=vertical?h:w;let best=null;
    // Dark narrow grout response; accumulate long lines at small camera tilt.
    for(let s=-.14;s<=.141;s+=.02){const profile=new Float64Array(n);const counts=new Uint16Array(n);
      for(let j=4;j<m-4;j++){for(let i=3;i<n-3;i++){const k=Math.round(i-s*(j-(m-1)/2));if(k<0||k>=n)continue;const p=vertical?j*w+i:i*w+j, step=vertical?1:w;const contrast=Math.max(0,Math.min(gray[p-2*step],gray[p+2*step])-gray[p]);profile[k]+=Math.min(35,contrast);counts[k]++;}}
      for(let i=0;i<n;i++)profile[i]/=counts[i]||1;
      const lo=Math.ceil(n*.12),hi=Math.floor(n*.88);const avg=profile.slice(lo,hi).reduce((a,b)=>a+b,0)/(hi-lo);const peaks=[];
      for(let i=lo+2;i<hi-2;i++)if(profile[i]>=profile[i-1]&&profile[i]>=profile[i+1]&&profile[i]>=profile[i-2]&&profile[i]>=profile[i+2]&&profile[i]>avg*1.22+.18)peaks.push(i);
      for(let d=10;d<=Math.min(100,(hi-lo)/2.9);d+=.5){for(const phase of peaks){let hits=0,strength=0,miss=0;const positions=[];for(let x=phase-Math.floor((phase-lo)/d)*d;x<hi;x+=d){if(x<lo)continue;let peak=null;for(const k of peaks)if(Math.abs(k-x)<=Math.min(2.2,d*.10)&&(!peak||profile[k]>profile[peak]))peak=k;if(peak!==null){hits++;strength+=profile[peak]-avg;positions.push([Math.round((x-phase)/d),peak]);}else miss++;}if(hits<3||hits/(hits+miss)<.72)continue;const score=(strength/(hits+miss))*Math.sqrt(hits)*(hits/(hits+miss));if(!best||score>best.score){const mx=positions.reduce((a,p)=>a+p[0],0)/hits,my=positions.reduce((a,p)=>a+p[1],0)/hits;const den=positions.reduce((a,p)=>a+(p[0]-mx)**2,0);const spacing=positions.reduce((a,p)=>a+(p[0]-mx)*(p[1]-my),0)/den;const offset=my-spacing*mx;best={spacing,offset:offset+Math.round((n/2-offset)/spacing)*spacing,slope:s,score,hits};}}}
    }return best;}
  const x=axis(true),y=axis(false);if(!x||!y||x.score<.5||y.score<.5||x.spacing/y.spacing<.75||x.spacing/y.spacing>1.33)return null;
  // Convert the fitted affine lattice into normalized-image corners of one reference tile.
  const sx=x.slope,sy=y.slope,den=1-sx*sy;const point=(i,j)=>{const a=x.offset+i*x.spacing-sx*(h-1)/2,b=y.offset+j*y.spacing-sy*(w-1)/2;return {u:(a+sx*b)/den/(w-1),v:(b+sy*a)/den/(h-1)};};
  return {corners:[point(0,0),point(1,0),point(1,1),point(0,1)],cols:1,rows:1,x,y};
}
export const snapGrid=p=>({x:Math.round(p.x/50)*50,y:Math.round(p.y/50)*50});
export const project=(H,x,y)=>{const d=H[6]*x+H[7]*y+H[8];return Math.abs(d)>1e-10?{x:(H[0]*x+H[1]*y+H[2])/d,y:(H[3]*x+H[4]*y+H[5])/d}:null;};
