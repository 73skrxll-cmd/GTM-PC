import {useLayoutEffect,useRef} from 'react';
import {playCue} from './sounds';

// Short, single-shot effect. Motion is derived from elapsed time so a slow
// frame or a change in display frequency cannot stretch out the transition.
export const burstDuration=3250;
function sparks(){
 let seed=4271;
 const next=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
 return Array.from({length:320},(_,i)=>{
  const angle=i*2.39996323+next()*.14,depth=.32+.68*next();
  const speed=195+next()*415;
  return {
   x:Math.cos(angle),y:Math.sin(angle),distance:speed,
   width:.8+depth*2.15,streak:i%3===0,delay:next()*90,
   drag:3+next()*2.2,gravity:12+next()*70,life:690+next()*455,
   tint:Math.floor(next()*4),shine:depth,twist:next()*30-15
  };
 });
}
const particles=sparks();
const clamp=(t:number)=>Math.max(0,Math.min(1,t));
const dark=['#27f7a2','#5bffab','#13d378','#bdffe2'];
const light=['#089151','#05aa60','#006d46','#009955'];

export function drawSelectionBurst(canvas:HTMLCanvasElement,elapsed:number,bright:boolean){
 const c=canvas.getContext('2d');
 if(!c)return;
 const w=canvas.width,h=canvas.height;
 c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,w,h);
 if(elapsed>=burstDuration)return;
 const scale=Math.min(w/1440,h/900);
 if(!scale)return;
 // The burst scales with the viewport. The mark and label stay in CSS pixels.
 const toCSS=scale*(canvas.clientWidth||w)/w;
 c.setTransform(scale,0,0,scale,w/2,h/2);
 c.save();
 const palette=bright?light:dark;
 const t=clamp(elapsed/burstDuration);
 // Fast initial spray, then let the remaining sparks drift as the glow fades.
 const motion=elapsed*.24+467*(1-Math.exp(-elapsed/614));
 const bloom=(.72+.28*Math.sin(Math.PI*clamp(elapsed/320)))*(1-t*t)**1.45;
 const halo=(radius:number,yscale:number,alpha:number)=>{
  c.save();
  c.scale(1,yscale);
  const g=c.createRadialGradient(0,0,0,0,0,radius);
  g.addColorStop(0,bright?'#3eff96':'#24ef89');
  g.addColorStop(.38,bright?'#10ec85b0':'#00e68188');
  g.addColorStop(.7,bright?'#0de77d36':'#00b66629');
  g.addColorStop(1,'#00a95600');
  c.globalAlpha=alpha;c.fillStyle=g;c.fillRect(-radius,-radius,2*radius,2*radius);c.restore();
 }
 halo(435+395*(1-Math.exp(-4.2*t)),.77,bloom*(bright?.68:.84));
 halo(205+240*t,.95,bloom*(bright?.42:.51));
 halo(690,.046,.64*(1-clamp(elapsed/420))**2);
 c.lineCap='round';
 for(const p of particles){
  const u=(motion-p.delay)/p.life;
  if(u<0||u>=1)continue;
  const offset=p.distance*(1-Math.exp(-p.drag*u)),r=64+offset;
  const x=p.x*r*1.2-p.twist*u*p.y,y=p.y*r*.81+p.twist*u*p.x+p.gravity*u*u;
  const streak=p.streak?48*Math.exp(-4.3*u)+3:1.8;
  const length=streak*p.shine;
  // Keep the entire stroke, including its trailing end, clear of the label.
  const marginX=Math.abs(x*toCSS)-Math.abs(p.x*length*toCSS)-104;
  const marginY=Math.abs(y*toCSS-107)-Math.abs(p.y*length*toCSS)-25;
  const textSpace=clamp(marginX/32)+clamp(marginY/25);
  const visibility=clamp(textSpace)*clamp(((Math.hypot(x,y)-length)*toCSS-81)/30);
  if(!visibility)continue;
  const fade=clamp(1.34*(1-u*u)*clamp((1-u)*2.4)*p.shine*visibility);
  c.globalAlpha=fade;
  c.strokeStyle=palette[p.tint];
  c.lineWidth=p.width*(1-.45*u);
  c.beginPath();c.moveTo(x,y);c.lineTo(x-p.x*length,y-p.y*length);
  c.stroke();
  if(p.shine>.8){
   const r=p.width*3.1;
   const glow=c.createRadialGradient(x,y,0,x,y,r);
   glow.addColorStop(0,palette[p.tint]);glow.addColorStop(1,palette[p.tint]+'00');
   c.fillStyle=glow;c.globalAlpha=.36*fade;
   c.fillRect(x-r,y-r,2*r,2*r);
  }
 }
 c.restore();
}

export function SelectionBurst(){
 const ref=useRef<HTMLCanvasElement>(null);
 const played=useRef(false);
 useLayoutEffect(()=>{
  const canvas=ref.current!;
  const bright=document.documentElement.dataset.theme==='white';
  const fit=()=>{
   const zoom=Math.min(devicePixelRatio,1.5,1920/Math.max(1,canvas.clientWidth),1200/Math.max(1,canvas.clientHeight));
   canvas.width=Math.round(canvas.clientWidth*zoom);
   canvas.height=Math.round(canvas.clientHeight*zoom);
  };
  fit();
  const start=performance.now();
  let frame=0;
  const draw=(now:number)=>{
   const elapsed=Math.max(0,now-start);
   drawSelectionBurst(canvas,elapsed,bright);
   if(elapsed<burstDuration)frame=requestAnimationFrame(draw);
  };
  draw(start);
  // Use the first painted burst as the trigger, including delayed arrivals.
  // StrictMode can run this effect twice during development.
  if(!played.current){played.current=true;playCue('selection')}
  window.addEventListener('resize',fit);
  return ()=>{cancelAnimationFrame(frame);window.removeEventListener('resize',fit)};
 },[]);
 return <canvas className="os-confirm-burst" ref={ref} aria-hidden="true"/>;
}
