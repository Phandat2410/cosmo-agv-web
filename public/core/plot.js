// Stable numeric domains: do not amplify IEEE-754 rounding noise into motion.
export function niceStep(value){
  if(!Number.isFinite(value)||value<=0)return 1;
  const power=10**Math.floor(Math.log10(value));
  return ([1,2,2.5,5,10].find(n=>n>=value/power-1e-12)??10)*power;
}
const tidy=n=>Number(n.toPrecision(12));
export function timeDomain(t,window=60){
  const end=Math.max(5,Number.isFinite(t)?t:0);
  const step=niceStep(Math.min(end,window)/5);
  const max=tidy(Math.ceil(end/step)*step);
  return {min:Math.max(0,tidy(max-window)),max,stepSize:step};
}
export function valueDomain(values,minSpan=.04){
  const valid=values.filter(Number.isFinite);let lo=valid.length?Math.min(...valid):0,hi=valid.length?Math.max(...valid):0;
  const center=lo/2+hi/2,span=Math.max(hi-lo,minSpan,Math.abs(center)*1e-12)*1.16;
  const step=niceStep(span/5);
  lo=tidy(Math.floor((center-span/2)/step)*step);hi=tidy(Math.ceil((center+span/2)/step)*step);
  return {min:lo,max:hi,stepSize:step};
}
export function formatTick(value,step){
  if(!Number.isFinite(value))return '';
  const digits=Math.min(8,Math.max(0,Math.ceil(-Math.log10(step||1))+1));
  return Number(value.toFixed(digits)).toString();
}
// Keep the radial departure in long trials. Compact older samples rather than
// discarding the beginning; preserve gaps so lost tracking is never bridged.
export function appendPathPoint(points,point,limit=6000){
  points.push(point);
  if(points.length<=limit)return;
  const end=Math.floor(limit/2),old=points.slice(0,end);
  const reduced=old.filter((p,i)=>i===0||i===old.length-1||i%2===0||p.x===null||old[i-1]?.x===null||old[i+1]?.x===null);
  if(reduced.length<old.length)points.splice(0,end,...reduced);
  else { // An exceptionally fragmented trace: keep the origin, mark a missing interval.
    points.splice(1,end-2,{x:null,y:null});
  }
}
